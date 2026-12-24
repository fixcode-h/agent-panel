/**
 * 「为什么停在这里」和父子协作时间线：从任务事实里拼出来的说法，不另记数据。
 * 运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { collabEvents } from '../collab-timeline.ts'
import { setLang } from '../i18n.ts'
import { Task } from '../schema.ts'
import { diagnoseTask } from './diagnosis.ts'
import { Diagnosis } from '../bug/diagnosis-schema.ts'
import { isPlanNudge } from '../task.ts'

setLang('zh')
const at = '2026-10-01T00:00:00.000Z'
const now = Date.parse(at) + 15 * 60_000
const msg = (id: string, extra: Record<string, unknown>) => ({
  id,
  role: 'agent',
  agentId: '',
  step: '',
  text: '',
  tools: [],
  at,
  ...extra,
})
const task = (id: string, extra: Record<string, unknown> = {}) =>
  Task.parse({ id, projectId: 'p', title: id, mode: 'chat', status: 'done', createdAt: at, updatedAt: at, ...extra })
const plan = (done: number) => ({
  id: 'pl',
  title: '',
  createdAt: at,
  doneAt: '',
  steps: Array.from({ length: 4 }, (_, i) => ({
    id: `s${i}`,
    title: `第 ${i + 1} 步`,
    status: i < done ? 'done' : 'pending',
  })),
})

test('停住的对话：说清计划还剩几步、下一步是什么，面板推过还停着也标出来', () => {
  const tk = task('a', {
    plans: [plan(2)],
    messages: [msg('n', { role: 'user', text: '【面板】你的计划才做了 2/4，也没有在等任何结果，这一轮却结束了。' })],
  })
  const d = diagnoseTask(tk, [], now)
  assert.equal(d.state, 'unfinished')
  assert.match(d.headline, /计划还没做完/)
  const p = d.items.find((x) => x.kind === 'plan')
  assert.equal(p?.text, '计划 2/4')
  assert.equal(p?.detail, '下一步：第 3 步')
  assert.match(d.items.find((x) => x.kind === 'nudge')?.text ?? '', /还没有回应/)
  // 同一条计划催促在界面上按提醒显示：新消息 panel 是 'nudge'，旧对话记成 'build' 也认，
  // 真正的合并编译结果同样是 'build'，不能因为正文里有【面板】就当成提醒
  assert.equal(isPlanNudge({ panel: 'nudge', text: '随便什么正文' }), true)
  assert.equal(isPlanNudge({ panel: 'build', text: '【面板】你的计划才做了 2/4' }), true)
  assert.equal(isPlanNudge({ panel: 'build', text: '【面板】这一轮跑了命令 / 改了文件，但没有计划就结束了' }), true)
  assert.equal(isPlanNudge({ panel: 'build', text: '合并编译：「购物车」跑完了：通过' }), false)
  assert.equal(isPlanNudge({ panel: 'background', text: '【面板】你的计划才做了' }), false)
})

test('在等子对话：列出在动的子对话，很久没输出的标红；停下的对话给出继续的提示', () => {
  const kid = {
    id: 'k',
    title: '改接口',
    status: 'running' as const,
    working: true,
    cliAlive: true,
    startedAt: at,
    lastActivityAt: at,
  }
  const d = diagnoseTask(task('p', { status: 'running' }), [kid], now)
  assert.equal(d.state, 'waiting')
  const row = d.items.find((x) => x.kind === 'child')
  assert.equal(row?.taskId, 'k')
  assert.equal(row?.tone, 'danger')
  assert.match(row?.detail ?? '', /15 分钟没有新输出/)
  const stopped = diagnoseTask(task('s', { status: 'stopped', stopReason: 'restart' }), [], now)
  assert.match(stopped.headline, /面板重启时中断/)
  assert.equal(stopped.items.at(-1)?.kind, 'hint')
})

test('协作时间线：父对话交代、面板推它、子对话汇报、用户直接说的按时间排，分清是谁发的', () => {
  const t = (n: number) => new Date(Date.parse(at) + n * 1000).toISOString()
  const root = task('root', {
    messages: [
      msg('r1', {
        at: t(3),
        role: 'user',
        text: '【子对话状态】做完了',
        panel: 'child',
        child: { id: 'k', title: '改接口', state: 'done' },
      }),
    ],
  })
  const kid = task('k', {
    parentTaskId: 'root',
    title: '改接口',
    messages: [
      msg('k1', { at: t(1), role: 'user', text: '把接口改了', peer: { id: 'root', rel: 'parent', kind: 'task' } }),
      msg('k2', {
        at: t(2),
        role: 'user',
        text: '【面板】你的计划才做了 1/4',
        peer: { id: 'root', rel: 'parent', kind: 'build' },
      }),
      msg('k3', { at: t(4), role: 'user', text: '顺便加个测试' }),
    ],
  })
  const ev = collabEvents(root, [kid])
  assert.deepEqual(
    ev.map((x) => [x.id, x.kind, x.source]),
    [
      ['k1', 'task', 'model'],
      ['k2', 'nudge', 'panel'],
      ['r1', 'report', 'panel'],
      ['k3', 'user', 'user'],
    ],
  )
  assert.equal(ev[0].subject, '把接口改了')
})

test('子对话的独立分支：合没合回按 git 查到的说，记录上的 state 合回了也还是 active', () => {
  const worktree = { path: '/w', branch: 'agent/k', baseBranch: 'main', state: 'active', note: '' }
  const kid = (extra: Record<string, unknown> = {}) => ({ ...task('k', { parentTaskId: 'p', worktree }), ...extra })
  const said = (tk: ReturnType<typeof kid>) => {
    const d = diagnoseTask(tk, [], now)
    return [d.state, d.headline, d.items.find((x) => x.kind === 'branch')?.text ?? '']
  }
  const open = ['unfinished', '这一轮结束了，改动还没合回', '独立分支里的改动还没合回父对话']
  assert.deepEqual(said(kid()), open, '还没问到 git 时按记录说')
  assert.deepEqual(said(kid({ branch: { baseBranch: 'main', merged: false } })), open)
  assert.deepEqual(said(kid({ branch: { baseBranch: 'main', merged: true } })), ['done', '这一轮答完了', ''])
  // 计划没做完是另一回事：合回了也照说，但不再提分支
  const planned = {
    ...kid({ branch: { baseBranch: 'main', merged: true } }),
    plans: task('x', { plans: [plan(2)] }).plans,
  }
  assert.deepEqual(said(planned), ['unfinished', '这一轮结束了，但计划还没做完', ''])
  // git 没读出来不等于合回了，也不能说成「还没合回」
  assert.deepEqual(said(kid({ branch: { baseBranch: 'main', merged: false, unreadable: '超时' } })), [
    'unfinished',
    '这一轮结束了，没查到改动合没合回',
    '没查到合没合回「main」：超时',
  ])
})

test('改动从没收下过就撤光了：说改动没了、还没重做，不说还没合回；收掉以后不说成交付完了', () => {
  const worktree = { path: '/w', branch: 'agent/k', baseBranch: 'main', state: 'active', note: '' }
  const files = [{ path: 'a.ts', add: 1, del: 0 }]
  const turnChanges = { spans: [], files, revertedAt: at }
  const kid = task('k', { parentTaskId: 'p', worktree, messages: [msg('a1', { text: '改好了', turnChanges })] })
  const said = (more: object) => diagnoseTask({ ...kid, ...more } as never, [], now).headline
  for (const git of [{ merged: true }, { merged: false, emptied: true }]) {
    const d = diagnoseTask({ ...kid, branch: { baseBranch: 'main', ...git } }, [], now)
    assert.equal(d.headline, '改动都撤掉了，还没重做')
    assert.deepEqual(
      d.items.map((x) => [x.kind, x.text]),
      [['hint', '要重做就在这里发消息告诉它；不做了就去父对话右栏点「解决」']],
    )
  }
  // 用户撤光以后自己又在分支里提交了：说成都没了，他会把分支连自己的提交一起删
  assert.equal(said({ branch: { baseBranch: 'main', merged: false } }), '这一轮结束了，改动还没合回')
  assert.equal(said({ archived: true }), '这一轮答完了')
  const done = { ...worktree, state: 'discarded' }
  assert.equal(said({ worktree: done, resolved: true, child: { droppedAt: at } }), '已解决：改动都撤掉了，没有交付')
})

test('用户结束了一次运行、停在先问他：说在等他决定，不说计划没做完', () => {
  const steps = [
    { id: 's1', title: '做登录页', status: 'waiting', waits: [{ kind: 'user', ref: 'ask-first', state: 'waiting' }] },
    { id: 's2', title: '推送', status: 'pending' },
  ]
  const d = diagnoseTask(task('t', { plans: [{ id: 'p1', createdAt: at, steps }] }), [], now)
  assert.equal(d.headline, '你结束了一次运行，在等你决定接下来怎么办')
  assert.equal(d.items.at(-1)?.text, '发消息告诉它接着做还是不做，它不会自己往下推')
})

test('诊断流程停在半路：子对话说清是诊断没走完、不说改动没合回；就地查的顶层对话照旧说这一轮答完了', () => {
  const d = Diagnosis.parse({ version: 1, at, confirmed: true, phase: 'cause', status: 'approved' })
  const bug = { kind: 'report', diagnoses: [d] }
  const kid = diagnoseTask(task('k', { parentTaskId: 'dad', bug }), [], now)
  assert.equal(kid.state, 'unfinished')
  assert.match(kid.headline, /诊断流程还没走完/)
  assert.doesNotMatch(kid.headline, /合回/)
  // 顶层对话没有「交付给谁」，也没有要合回的分支：标题栏、侧栏都不算它没做完，这里也不能说两样话
  const top = diagnoseTask(task('t', { bug }), [], now)
  assert.equal(top.state, 'done')
  assert.match(top.headline, /这一轮答完了/)
})
