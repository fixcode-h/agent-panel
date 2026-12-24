import assert from 'node:assert/strict'
import test from 'node:test'
import { targetView } from '../conv-watch/view.ts'
import { setLang } from '../i18n.ts'
import { lifeNext, lifeWordFacts } from '../life-next.ts'
import type { LifeFacts } from '../lifecycle.ts'
import type { Task } from '../schema.ts'
import {
  type ChildEntry,
  childReport,
  childState,
  newTask,
  restartInterrupted,
  taskSettled,
  taskState,
} from '../task.ts'
import { diagnoseTask } from '../tasks/diagnosis.ts'
import { predState } from './after.ts'
import { childRow } from './row.ts'
import { childStage } from './stage.ts'

setLang('zh')
const at = '2026-12-23T00:00:00.000Z'
const kid = (more: object = {}) =>
  ({
    ...newTask({ projectId: 'p1', mode: 'chat', prompt: '改一下' } as never, undefined, '', 'kid'),
    id: 'kid',
    title: '子对话',
    createdAt: at,
    updatedAt: at,
    parentTaskId: 'dad',
    status: 'done',
    changes: [{ path: 'a.ts', add: 1, del: 0 }],
    child: { unaccepted: 2 },
    ...more,
  }) as Task
const row = (x: Task) =>
  childRow(x, {
    cliAlive: false,
    background: 0,
    childNeeds: 0,
    worktree: { checked: false, value: null },
    full: true,
    lastReply: '',
    stopReason: undefined,
  })

test('改了文件没请父对话验收：上报、子对话栏、侧栏、右栏「状态」、列子对话、等待都是同一个说法', () => {
  const x = kid({ mergedAt: at })
  const r = childReport(x)
  assert.deepEqual([r.state, r.settle, r.notify], ['unfinished', 'hold', true])
  assert.equal(r.why, '未完成：收下以后又改了文件，还没再请你验收')
  assert.equal(childState(row(x) as ChildEntry), 'unfinished')
  assert.equal(taskState(x), 'unfinished')
  const d = diagnoseTask(x)
  assert.equal(d.headline, '收下以后又改了文件，还没再请父对话验收')
  assert.ok(d.items.some((i) => i.text === '2 个改过的文件还没请父对话验收'))
  const facts = { kind: 'conversation', state: 'unfinished', waitsOn: [], ...lifeWordFacts(x) } as unknown as LifeFacts
  assert.match(lifeNext(facts)!.text, /^收下以后又改了文件，还没再请父对话验收/)
  assert.equal(childStage(x, []).text, '收下以后又改了文件，还没再请父对话验收')
  // 排在它后面的、等它合回的：不能凭上一次收下放行
  assert.equal(predState(x), 'pending')
  assert.equal(targetView(x, 'unfinished').mergedAt, undefined)
  assert.equal(predState(kid({ mergedAt: at, child: {} })), 'done')
})

test('标了完成、在独立分支里、顶层的、收起的、正在跑的、已经请了收尾的：不算没请验收', () => {
  const state = (more: object) => childReport(kid(more)).state
  assert.equal(state({ resolved: true }), 'done')
  assert.equal(state({ archived: true }), 'done')
  assert.equal(state({ worktree: { state: 'active' } }), 'done', '合没合回由 git 说了算')
  assert.equal(taskState(kid({ parentTaskId: '' })), 'done')
  assert.equal(state({ working: true }), 'running')
  assert.equal(state({ child: { unaccepted: 2, wrapRequest: { state: 'requested', at } } }), 'wrapup')
  // 升级前就停着的没有这个数：照旧是已完成
  assert.equal(state({ child: undefined }), 'done')
})

test('只差父对话验收的：面板重启不落成「已中断」，留着的 CLI 进程照样能回收', () => {
  assert.equal(restartInterrupted(kid()), false)
  assert.equal(taskSettled(kid()), true)
})

test('合回以后又接着做、还没再收的：新排在它后面的、等它合回的不能凭上一次放行', () => {
  const later = '2026-12-23T01:00:00.000Z'
  const own = { state: 'active' }
  const cases: [string, string, object][] = [
    ['用户在页面上合回、停着没再动', 'done', { worktree: own, turnDoneAt: '2026-12-22T00:00:00.000Z' }],
    ['合回以后又说过一轮，分支还留着：又改了没合', 'pending', { worktree: own, turnDoneAt: later }],
    ['又开工了，改没改还不知道', 'pending', { worktree: own, working: true }],
    ['共用目录的又开工了', 'pending', { working: true }],
    ['共用目录的只回答了几句话', 'done', { turnDoneAt: later }],
    ['父对话刚收下、这一轮还没说完', 'done', { working: true, child: { accepted: true } }],
    ['已经完成', 'done', { worktree: own, turnDoneAt: later, resolved: true }],
  ]
  for (const [name, want, more] of cases) {
    const x = kid({ mergedAt: at, child: {}, ...more })
    assert.equal(predState(x), want, name)
    assert.equal(!!targetView(x, 'done').mergedAt, want === 'done', name)
  }
})
