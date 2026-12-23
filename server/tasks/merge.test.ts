import { setChild } from '../../shared/children/task-child.ts'
/**
 * 子对话收尾（server/tasks/merge/）：submit_merge 的各道校验、finish_child 合回独立分支、
 * 冲突时退回子对话且保留分支、父对话目录挡路时留给父对话处理、分支上没有新改动、合并途中 / 父对话测试中的重复收尾，
 * 以及共用目录没请求收尾就不收。
 *
 * 为什么这样搭：merge/ 只做编排（校验、先提交、记收尾请求、按结果改状态和通知），真正的 git 合并在
 * TasksScope.integrate（children.ts）里，它要整套 tasksApi 闭包才建得起来。这里给一个最小的假 scope，
 * integrate 直接调 children.ts 用的同一个 integrateBranch（worktree-integrate.ts）在真实的临时仓库上合，
 * 这样「提交到分支 → 合进原目录 → 冲突 / 挡路撤回」走的是真实 git 和真实文案，断言的是 merge/ 自己的状态流转。
 * 运行：npx tsx --test server/tasks/merge.test.ts
 */
import assert from 'node:assert/strict'
import { execSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
// 这个工具包会先把数据目录指到临时目录、清掉外面的 GIT_DIR 等变量、固定中文，再加载 worktree.ts
import { createWorktree, git, project, removeWorktree, tid } from '../exec/worktree-test-kit.ts'
import type { Task as TaskT } from '../../shared/schema.ts'
import type { TasksScope } from './scope.ts'
import { fakeEdit } from './store-test-kit.ts'

// 下面这些模块（日志、附件等）加载时会读数据目录：必须在上面的工具包设好 AGENT_PANEL_DATA 之后再加载
const { Task, TaskMessage, TaskStep, PlanStep, TaskPlan, TestStep } = await import('../../shared/schema.ts')
const { createMerge } = await import('./merge/index.ts')
const { createClaims } = await import('../claims.ts')
const { integrateBranch } = await import('../exec/worktree-integrate.ts')
const { gitHead, gitSnapshot } = await import('../exec/git.ts')
const { forwardBuildResult } = await import('./build-results.ts')
const { beginTurnChanges, endTurnChanges } = await import('../turn/changes.ts')
const { beginKeptTurn } = await import('../turn/keep/turn.ts')
const { markReview } = await import('../turn/keep/since.ts')
const { turnFilesHook } = await import('../hooks/turn-files.ts')
const { overrideRequest } = await import('../hooks/overrides.ts')
const { replies } = await import('../exec/panel-requests.ts')
const { REVIEW_GATE } = await import('../../shared/hooks/override.ts')

const REVIEWER = 'a-reviewer'
const at = '2026-10-31T00:00:00.000Z'

/** 计划：改代码、评审都做完，只剩面板标的「合回」 */
function plan(extra: Parameters<typeof PlanStep.parse>[0][] = []) {
  return TaskPlan.parse({
    id: 'plan-1',
    createdAt: at,
    steps: [
      { id: '1', title: '改代码', status: 'done' },
      { id: '2', title: '评审本次改动', status: 'done', review: true },
      ...extra,
      { id: '9', title: '合回', status: 'pending', wrapUp: 'merge' },
    ],
  })
}

/** 一次通过的评审（spawn_agents 派出去的子任务） */
const review = () =>
  TaskStep.parse({
    id: 'kid/sub/r1',
    parentId: 'kid',
    slot: 'sub',
    title: '评审改动',
    agentId: REVIEWER,
    status: 'done',
    output: '没有问题',
    // 门禁只认评审用 submit_verdict 交的结论（ADR 0041 第 16 节）
    submitted: { verdict: 'pass', at },
  })

const task = (over: Record<string, unknown>) =>
  Task.parse({ projectId: 'p', mode: 'chat', status: 'done', createdAt: at, updatedAt: at, ...over })

/**
 * 最小的 TasksScope：只放 merge.ts 用到的名字，调用都记下来供断言。
 * integrate 和 children.ts 一样调 integrateBranch：换分支 / 挡路检查 → 试合并 → 冲突撤回 / 没有新改动 / 提交
 */
function rig(repo: string, tasks: TaskT[]) {
  const map = new Map(tasks.map((x) => [x.id, x]))
  const jobs: { name: string; state: string }[] = []
  const woke: { id: string; text: string }[] = []
  const toChild: { id: string; text: string }[] = []
  const advanced: string[] = []
  const integrated: string[] = []
  const released: string[] = []
  const claims = createClaims()
  const s = {
    live: new Map(),
    claims,
    store: {
      get: async (id: string) => map.get(id) ?? null,
      list: async () => [...map.values()],
      update: async (id: string, tk: TaskT) => void map.set(id, tk),
      edit: fakeEdit((id) => map.get(id)),
    },
    background: {
      list: () => jobs,
      occupants: () => [],
      // 父对话替子对话申请编译时起的后台命令：只记下来，结果由用例自己交给 forwardBuildResult
      start: (job: { name: string }) => {
        jobs.push({ name: job.name, state: 'queued' })
        return { ok: true, id: `job-${jobs.length}` }
      },
    },
    deps: {
      agents: { list: async () => [{ id: REVIEWER, name: '评审', origin: 'builtin:reviewer' }] },
      projects: { get: async () => null },
    },
    parentTesting: () => false,
    reportedState: new Map(),
    reportKey: (tk: TaskT, state: string) => `${tk.id}:${state}`,
    peerOf: async (from: TaskT, rel: string, kind: string, subject: string) => ({
      id: from.id,
      title: from.title,
      name: '',
      rel,
      kind,
      subject,
    }),
    wakeConv: async (id: string, text: string) => void woke.push({ id, text }),
    alertOn: () => () => undefined,
    noteParent: async () => {},
    advanceChildTo: async (id: string) => {
      advanced.push(id)
      return { holds: [], info: '' }
    },
    mergeLock: async (_id: string, fn: () => Promise<unknown>) => fn(),
    releaseAfter: async (id: string) => void released.push(id),
    integrate: async (tk: TaskT) => {
      integrated.push(tk.id)
      return integrateBranch(repo, tk.worktree!, tk.title)
    },
    sendToChild: async (_parent: string, id: string, text: string) => void toChild.push({ id, text }),
    parentTestStepsOf: async () => [],
    startQueue: new Set(),
    childUnmerged: async () => false,
    taskDir: async () => repo,
  } as unknown as TasksScope
  return { m: createMerge(s), s, map, jobs, woke, toChild, advanced, integrated, released, claims }
}

/** 一个在独立分支里干活的子对话和它的父对话；分支开在真实的临时仓库上 */
async function setup(over: Record<string, unknown> = {}) {
  const repo = project()
  const id = tid()
  const wt = await createWorktree(repo, id, 'kid')
  const base = git(repo, 'rev-parse', 'HEAD').toString().trim()
  const parent = task({ id: 'root', title: '父对话' })
  const kid = task({
    id,
    parentTaskId: 'root',
    title: '子对话',
    worktree: wt,
    baseRef: base,
    steps: [review()],
    plans: [plan()],
    messages: [{ id: 'u1', role: 'user', text: '加一个 b.txt', at }],
    ...over,
  })
  const r = rig(repo, [parent, kid])
  return { repo, wt, parent, kid, ...r, cleanup: () => removeWorktree(repo, wt, true) }
}

const handoff = { files: 'b.txt — 新加的文件' }
const tests = 'npm run test:unit 通过'

/** 读文件内容、换行统一成 LF：Windows 上 Git 默认 core.autocrlf=true，合并后检出到原目录的是 CRLF */
const readText = (f: string) => readFileSync(f, 'utf8').replace(/\r\n/g, '\n')

test('submit_merge：不是子对话、没写 tests、后台命令没跑完、计划没做完时都不收', async () => {
  const x = await setup()
  try {
    assert.match((await x.m.submitMerge('root', '', tests, false, handoff)).info, /只有子对话/)
    assert.match((await x.m.submitMerge(x.kid.id, '', '', false, handoff)).info, /tests 里写上/)
    x.jobs.push({ name: '单测', state: 'running' })
    const bg = await x.m.submitMerge(x.kid.id, '', tests, false, handoff)
    assert.equal(bg.ok, false)
    assert.match(bg.info, /后台还有命令没跑完（「单测」）/)
    x.jobs.length = 0
    x.map.get(x.kid.id)!.plans = [plan([{ id: '3', title: '补测试', status: 'running' }])]
    const left = await x.m.submitMerge(x.kid.id, '', tests, false, handoff)
    assert.equal(left.ok, false)
    assert.match(left.info, /计划还有步骤没做完（3「补测试」）/)
    // 被拒的请求不能留下收尾记录，也不能叫起父对话
    assert.equal(x.map.get(x.kid.id)!.child?.wrapRequest, undefined)
    assert.deepEqual(x.woke, [])
  } finally {
    await x.cleanup()
  }
})

test('submit_merge：同时差几件时一次列全，按先做哪个排；做法和上次一样的不再贴一遍', async () => {
  const x = await setup({
    steps: [],
    plans: [plan([{ id: '3', title: '补测试', status: 'running' }])],
    requests: [{ id: 'q1', kind: 'question', title: '用哪种格式', at }],
  })
  try {
    x.jobs.push({ name: '单测', state: 'running' })
    const r = await x.m.submitMerge(x.kid.id, '', '', false, {})
    assert.equal(r.ok, false)
    assert.match(r.info, /还差 6 件/)
    const order = [/提问/, /3「补测试」/, /「单测」/, /还没有真的派过「评审」/, /tests 里写上/, /handoff 里还缺/]
    const at6 = order.map((re) => r.info.search(re))
    assert.deepEqual(
      at6,
      [...at6].sort((a, b) => a - b),
      '按做事的顺序排',
    )
    assert.ok(at6.every((i) => i >= 0))
    assert.match(r.info, /面板才能接着查：评审列的高级、中级意见/, '现在查不了的先说一声')
    assert.match(r.info, /收尾前先派一次「评审」/)
    assert.doesNotMatch(r.info, /按这个模板写/, '前面还有事，交接摘要的模板先不贴')
    assert.ok(r.info.length < 4000, `太长：${r.info.length}`)
    // 什么都没动又调一次：差什么照样列全，怎么做不再贴
    const again = await x.m.submitMerge(x.kid.id, '', '', false, {})
    assert.match(again.info, /还差 6 件/)
    assert.doesNotMatch(again.info, /收尾前先派一次「评审」/)
    assert.match(again.info, /做法和上次退回时写的一样/)
    assert.equal(x.map.get(x.kid.id)!.child?.wrapRequest, undefined)
  } finally {
    await x.cleanup()
  }
})

/** 评审跑完的那一刻：把分支目录现在的样子记成它的快照（真实流程里由派评审时的 reviewDiff 记，见 shared/engine/helpers.ts） */
async function reviewedNow(x: Awaited<ReturnType<typeof setup>>, over: Record<string, unknown> = {}) {
  ;(x.s as { taskDir: unknown }).taskDir = async (tk: TaskT) => tk.worktree?.path ?? x.repo
  const kid = x.map.get(x.kid.id)!
  kid.steps = [
    TaskStep.parse({
      ...review(),
      startedAt: new Date().toISOString(),
      snapshot: await gitSnapshot(x.wt.path),
      snapshotHead: await gitHead(x.wt.path),
      ...over,
    }),
  ]
  return kid
}

test('submit_merge：评审之后没再改文件就不用再评，换了一份新计划也一样，新计划里还开着的评审步骤由面板标完成', async () => {
  const x = await setup()
  try {
    writeFileSync(path.join(x.wt.path, 'b.txt'), '1\n')
    const kid = await reviewedNow(x)
    // 评审做完、那份计划收了，换了一份新的：里面又列了一条评审步骤
    kid.plans = [
      { ...plan(), doneAt: at },
      TaskPlan.parse({
        id: 'plan-2',
        createdAt: at,
        steps: [
          { id: '1', title: '跑完整测试', status: 'done' },
          { id: '2', title: '评审本次改动', status: 'pending', review: true },
          { id: '9', title: '合回', status: 'pending', wrapUp: 'merge' },
        ],
      }),
    ]
    const ok = await x.m.submitMerge(kid.id, '', tests, false, handoff)
    assert.equal(ok.ok, true, ok.info)
    const step = x.map.get(kid.id)!.plans.at(-1)!.steps[1]
    assert.equal(step.status, 'done', '页面上不能留着一条没做的评审')
    assert.match(step.note, /没再改/)
  } finally {
    await x.cleanup()
  }
})

test('submit_merge：评审之后又改了文件就要接着上次评审看这部分，计划里的评审步骤退回进行中；看过增量才收', async () => {
  const x = await setup()
  try {
    writeFileSync(path.join(x.wt.path, 'b.txt'), '1\n')
    const kid = await reviewedNow(x)
    writeFileSync(path.join(x.wt.path, 'c.ts'), 'export const c = 1\n')
    const no = await x.m.submitMerge(kid.id, '', tests, false, handoff)
    assert.equal(no.ok, false, '评审完又改了逻辑，面板要发现')
    assert.match(no.info, /c\.ts/)
    assert.doesNotMatch(no.info, /b\.txt（/, '评审看过的不再列')
    assert.match(no.info, /resume 写 "kid\/sub\/r1"/, '接着上次评审的会话，不另起一个')
    const step = x.map.get(kid.id)!.plans[0].steps[1]
    assert.equal(step.status, 'running', '页面上评审那一步跟着退回进行中')
    assert.match(step.note, /评审之后又改了/)
    // 复看派出去清掉了说明，正在看：再来收尾照样退回，但不能又标成要修（没人会再清它，看完了还挂着）
    const again = TaskStep.parse({ ...review(), id: 'kid/sub/r2', session: 'kid/sub/r1', status: 'running' })
    again.submitted = undefined
    kid.steps.push(again)
    step.note = ''
    assert.equal((await x.m.submitMerge(kid.id, '', tests, false, handoff)).ok, false)
    assert.equal(x.map.get(kid.id)!.plans[0].steps[1].note, '')
    // 看到一半面板重启、断了：再来收尾时把又改了什么写回来，不留一条没有说明的「进行中」
    again.status = 'pending'
    again.interrupted = true
    assert.equal((await x.m.submitMerge(kid.id, '', tests, false, handoff)).ok, false)
    assert.match(x.map.get(kid.id)!.plans[0].steps[1].note, /评审之后又改了/)
    kid.steps.pop()
    // 看过增量：最近一次评审的快照就是现在的样子
    kid.steps.push(
      TaskStep.parse({
        ...review(),
        id: 'kid/sub/r2',
        session: 'kid/sub/r1',
        title: '复看',
        startedAt: new Date().toISOString(),
        snapshot: await gitSnapshot(x.wt.path),
        snapshotHead: await gitHead(x.wt.path),
      }),
    )
    const ok = await x.m.submitMerge(kid.id, '', tests, false, handoff)
    assert.equal(ok.ok, true, ok.info)
    assert.equal(x.map.get(kid.id)!.plans[0].steps[1].status, 'done')
  } finally {
    await x.cleanup()
  }
})

test('submit_merge：评审之后只改了注释或配置值，在处置里逐个文件写明原因就不用再评，原因交给父对话', async () => {
  const x = await setup()
  try {
    const kid = await reviewedNow(x)
    writeFileSync(path.join(x.wt.path, 'c.ts'), '// 说明\nexport const c = 1\n')
    writeFileSync(path.join(x.wt.path, 'd.ts'), 'export const LIMIT = 30\n')
    const skip = (id: string, reason: string) => ({ id, decision: 'skip' as const, reason })
    const half = await x.m.submitMerge(kid.id, '', tests, false, handoff, [skip('c.ts', '只补了一行注释，没动代码')])
    assert.equal(half.ok, false)
    assert.match(half.info, /d\.ts/)
    assert.doesNotMatch(half.info, /c\.ts（/, '写明原因的不再列')
    const all = [skip('c.ts', '只补了一行注释，没动代码'), skip('./d.ts', '只把上限的值从 20 调到 30')]
    const ok = await x.m.submitMerge(kid.id, '', tests, false, handoff, all)
    assert.equal(ok.ok, true, ok.info)
    assert.match(x.woke[0].text, /c\.ts：没再评.*只补了一行注释/)
  } finally {
    await x.cleanup()
  }
})

test('submit_merge：用户放行过评审、还差交接摘要时，放行留着不用掉，补上摘要就能收', async () => {
  const x = await setup({ steps: [] })
  try {
    const override = { by: 'user' as const, reason: '用户要求先合并这一版，评审下一版再补' }
    const no = await x.m.submitMerge(x.kid.id, '', tests, false, handoff, [], override)
    assert.match(no.info, /用户还没在卡片上放行：先调用面板工具 request_override/)
    // 用户在卡片上点了放行（只放行这一次）
    const kid = x.map.get(x.kid.id)!
    const card = overrideRequest(
      { task: kid, signal: new AbortController().signal, newId: () => 'ov1', changed: () => {} },
      { gate: REVIEW_GATE, reason: '用户说先合并' },
    )
    replies.get(kid.requests[0].id)!({ allow: true })
    assert.equal((await card).ok, true)
    const half = await x.m.submitMerge(x.kid.id, '', tests, false, {}, [], override)
    assert.equal(half.ok, false)
    assert.doesNotMatch(half.info, /评审/)
    const ok = await x.m.submitMerge(x.kid.id, '', tests, false, handoff, [], override)
    assert.equal(ok.ok, true, ok.info)
    assert.equal(x.map.get(x.kid.id)!.reviewOverride?.by, 'user')
    assert.match(
      (await x.m.submitMerge(x.kid.id, '', tests, false, handoff, [], override)).info,
      /用户还没在卡片上放行/,
      '放行只管那一次',
    )
  } finally {
    await x.cleanup()
  }
})

test('submit_merge：独立分支没派过评审时被评审门禁拦下；交接要点缺必填项时也不收', async () => {
  const x = await setup({ steps: [] })
  try {
    const r = await x.m.submitMerge(x.kid.id, '', tests, false, handoff)
    assert.equal(r.ok, false)
    assert.match(r.info, /还没有真的派过「评审」/)
    x.map.get(x.kid.id)!.steps = [review()]
    const h = await x.m.submitMerge(x.kid.id, '', tests, false, {})
    assert.equal(h.ok, false)
    assert.match(h.info, /handoff 里还缺「关键文件和模块」/)
    assert.equal(x.map.get(x.kid.id)!.child?.wrapRequest, undefined)
  } finally {
    await x.cleanup()
  }
})

test('submit_merge：先把没提交的改动提交到子对话分支，记下收尾请求、交接摘要，并叫起父对话', async () => {
  const x = await setup()
  try {
    writeFileSync(path.join(x.wt.path, 'b.txt'), 'b\n')
    const r = await x.m.submitMerge(x.kid.id, '加文件', tests, false, handoff)
    assert.equal(r.ok, true, r.info)
    assert.match(r.info, /已请父对话收尾/)
    // 改动已经在分支上成了一个提交，工作区是干净的
    assert.equal(git(x.wt.path, 'status', '--porcelain').toString().trim(), '')
    assert.match(git(x.wt.path, 'log', '--oneline', '-1').toString(), /Agent 面板：子对话 — 加文件/)
    const kid = x.map.get(x.kid.id)!
    assert.equal(kid.child?.wrapRequest?.state, 'requested')
    assert.equal(kid.child?.wrapRequest?.tests, tests)
    // 交接摘要带上面板补的事实：分支名、改动文件
    assert.match(kid.child?.handoff!.text, new RegExp(x.wt.branch))
    assert.match(kid.child?.handoff!.text, /b\.txt/)
    assert.equal(kid.plans.at(-1)!.steps.at(-1)!.status, 'waiting')
    assert.equal(x.woke.length, 1)
    assert.equal(x.woke[0].id, 'root')
    assert.match(x.woke[0].text, /【收尾请求】/)
    assert.match(x.woke[0].text, /调用 finish_child/)
  } finally {
    await x.cleanup()
  }
})

test('直接修的用户 Bug（kind: "fix"，分析稿 B2）：没写根因一句不收；收下时出只读的修复简报，也交给父对话', async () => {
  const x = await setup({ bug: { kind: 'fix' } })
  try {
    writeFileSync(path.join(x.wt.path, 'b.txt'), 'b\n')
    const no = await x.m.submitMerge(x.kid.id, '加文件', tests, false, handoff)
    assert.equal(no.ok, false)
    assert.match(no.info, /handoff\.cause 写根因一句/)
    assert.equal(x.map.get(x.kid.id)!.child?.wrapRequest, undefined)
    const r = await x.m.submitMerge(x.kid.id, '补上 b.txt', tests, false, { ...handoff, cause: '漏建了 b.txt' })
    assert.equal(r.ok, true, r.info)
    const kid = x.map.get(x.kid.id)!
    assert.equal(kid.bug?.fixBrief?.cause, '漏建了 b.txt')
    assert.equal(kid.bug?.fixBrief?.verify, tests)
    assert.ok(kid.bug?.fixBrief?.files.includes('b.txt'))
    // 子对话里一行能展开回看，不用确认
    const line = kid.messages.at(-1)!
    assert.equal(line.panel, 'note')
    assert.match(line.text, /修复简报|Fix brief/)
    assert.match(x.woke[0].text, /简版报告：根因：漏建了 b\.txt/)
  } finally {
    await x.cleanup()
  }
})

test('finish_child：子对话没请求收尾时不合并', async () => {
  const x = await setup()
  try {
    writeFileSync(path.join(x.wt.path, 'b.txt'), 'b\n')
    const r = await x.m.finishChild(x.parent, x.kid.id)
    assert.equal(r.ok, false)
    assert.match(r.info, /还没请求收尾/)
    assert.deepEqual(x.integrated, [])
    assert.equal(existsSync(path.join(x.repo, 'b.txt')), false)
  } finally {
    await x.cleanup()
  }
})

test('finish_child：合回成功时改动进了原目录，收尾步骤标完成、收尾请求清掉，再交给 advanceChildTo 收口', async () => {
  const x = await setup()
  try {
    writeFileSync(path.join(x.wt.path, 'b.txt'), 'b\n')
    assert.equal((await x.m.submitMerge(x.kid.id, '', tests, false, handoff)).ok, true)
    const r = await x.m.finishChild(x.parent, x.kid.id)
    assert.equal(r.ok, true, r.info)
    assert.match(r.info, /已把子对话「子对话」合回/)
    assert.equal(readText(path.join(x.repo, 'b.txt')), 'b\n')
    const kid = x.map.get(x.kid.id)!
    assert.equal(kid.child?.wrapRequest, undefined)
    assert.equal(kid.plans.at(-1)!.steps.at(-1)!.status, 'done')
    assert.match(kid.messages.at(-1)!.text, /【父对话收尾】已合回原分支/)
    // 删分支、置完成不在这里做：只走 advanceChildTo（见 docs/lessons/child-wrapup.md）
    assert.deepEqual(x.advanced, [x.kid.id])
    assert.ok(existsSync(x.wt.path))
    assert.equal(x.m.merging.size, 0)
    // 合回就记下时间，并扫一遍父对话名下排在它后面的子对话（create_conversation 的 after）
    assert.ok(kid.mergedAt)
    assert.deepEqual(x.released, ['root'])
  } finally {
    await x.cleanup()
  }
})

test('finish_child：和原分支冲突时退回子对话，分支和目录都留着，原目录不变', async () => {
  const x = await setup()
  try {
    writeFileSync(path.join(x.wt.path, 'README.md'), '# 子对话改的\n')
    assert.equal((await x.m.submitMerge(x.kid.id, '', tests, false, handoff)).ok, true)
    // 父对话这边同一行也改了并提交：合并必然冲突
    writeFileSync(path.join(x.repo, 'README.md'), '# 父对话改的\n')
    git(x.repo, 'commit', '-qam', 'parent edit')
    const head = git(x.repo, 'rev-parse', 'HEAD').toString().trim()
    const r = await x.m.finishChild(x.parent, x.kid.id)
    assert.equal(r.ok, false)
    // 只有真冲突算 conflict：界面的「用 AI 合并」按钮只在这时给
    assert.equal(r.kind, 'conflict')
    assert.match(r.info, /没能合回子对话「子对话」/)
    assert.match(r.info, /已经退回给它处理/)
    assert.match(r.info, /README\.md/)
    // 原目录还在合并前的提交上、没有留下合了一半的状态
    assert.equal(git(x.repo, 'rev-parse', 'HEAD').toString().trim(), head)
    assert.equal(readText(path.join(x.repo, 'README.md')), '# 父对话改的\n')
    assert.equal(git(x.repo, 'status', '--porcelain').toString().trim(), '')
    const kid = x.map.get(x.kid.id)!
    assert.equal(kid.child?.wrapRequest?.state, 'failed')
    assert.match(kid.child?.wrapRequest!.info, /冲突/)
    // 收尾步骤退回进行中，写清没合回
    const wrap = kid.plans.at(-1)!.steps.at(-1)!
    assert.equal(wrap.status, 'running')
    assert.match(wrap.note, /没能合回/)
    // 错误交给子对话，不收口、不删分支
    assert.equal(x.toChild.length, 1)
    assert.match(x.toChild[0].text, /没能合回原分支/)
    assert.deepEqual(x.advanced, [])
    assert.ok(existsSync(x.wt.path))
    assert.notEqual(git(x.repo, 'branch', '--list', x.wt.branch).toString().trim(), '')
    assert.equal(x.m.merging.size, 0)
    // 退回之后再收尾：没重新请求就不收
    const again = await x.m.finishChild(x.parent, x.kid.id)
    assert.equal(again.ok, false)
    assert.match(again.info, /上次没合进去/)
  } finally {
    await x.cleanup()
  }
})

// 父对话目录挡路（审计 F2）：以前和冲突一样退回并叫醒子对话，子对话动不了父对话的目录，两边互相等或来回空转
test('finish_child：父对话目录挡路（暂存区、未提交改动 / 未跟踪文件重叠、换了分支、没做完的合并）时留给父对话，清掉后再收就合进去', async () => {
  const scenes = ['staged', 'dirty', 'untracked', 'branch', 'merge-head'] as const
  for (const scene of scenes) {
    const x = await setup()
    try {
      writeFileSync(path.join(x.wt.path, 'README.md'), '# 子对话改的\n')
      writeFileSync(path.join(x.wt.path, 'new.txt'), 'kid\n')
      assert.equal((await x.m.submitMerge(x.kid.id, '', tests, false, handoff)).ok, true)
      const base = x.wt.baseBranch!
      // 每种挡路：怎么造出来、父对话看到的说法里要点名什么、父对话按说法怎么清掉
      const how = {
        staged: {
          make: () => (writeFileSync(path.join(x.repo, 'staged.txt'), 'x\n'), git(x.repo, 'add', 'staged.txt')),
          name: /staged\.txt/,
          clear: () => git(x.repo, 'commit', '-qm', 'parent staged'),
        },
        dirty: {
          make: () => writeFileSync(path.join(x.repo, 'README.md'), '# 父对话没提交的\n'),
          name: /README\.md/,
          clear: () => git(x.repo, 'stash', '-q'),
        },
        untracked: {
          make: () => writeFileSync(path.join(x.repo, 'new.txt'), 'parent\n'),
          name: /new\.txt/,
          clear: () => git(x.repo, 'stash', '-q', '-u'),
        },
        branch: {
          make: () => git(x.repo, 'switch', '-q', '-c', 'feature-x'),
          name: new RegExp(`「feature-x」[\\s\\S]*git switch ${base}`),
          clear: () => git(x.repo, 'switch', '-q', base),
        },
        'merge-head': {
          make: () => {
            git(x.repo, 'switch', '-q', '-c', 'side')
            writeFileSync(path.join(x.repo, 's.txt'), 's\n')
            git(x.repo, 'add', '.')
            git(x.repo, 'commit', '-qm', 's')
            git(x.repo, 'switch', '-q', base)
            git(x.repo, 'merge', '--no-commit', '--no-ff', 'side')
          },
          name: /MERGE_HEAD/,
          clear: () => git(x.repo, 'merge', '--abort'),
        },
      }[scene]
      how.make()
      const r = await x.m.finishChild(x.parent, x.kid.id)
      assert.equal(r.ok, false, scene)
      assert.equal(r.kind, scene === 'branch' ? 'branch' : 'blocked', scene)
      assert.match(r.info, /原因在你的目录，不在子对话/, scene)
      assert.match(r.info, how.name, scene)
      assert.match(r.info, /再调用 finish_child/, scene)
      // 一行原因带上具体文件（暂存区那条以前只剩冒号，文件名被截掉）
      if (scene !== 'branch' && scene !== 'merge-head') assert.match(r.why ?? '', how.name, scene)
      const kid = x.map.get(x.kid.id)!
      assert.equal(kid.child?.wrapRequest?.state, 'requested', `${scene}：收尾请求留着`)
      const wrap = kid.plans.at(-1)!.steps.at(-1)!
      assert.equal(wrap.status, 'waiting', scene)
      assert.match(wrap.note, /父对话的目录挡住了合并/, scene)
      assert.deepEqual(x.toChild, [], `${scene}：不叫醒子对话，叫醒会清掉收尾请求`)
      assert.deepEqual(x.advanced, [], scene)
      how.clear()
      const again = await x.m.finishChild(x.parent, x.kid.id)
      assert.equal(again.ok, true, `${scene}：${again.info}`)
      assert.equal(readText(path.join(x.repo, 'README.md')), '# 子对话改的\n', scene)
      assert.equal(x.map.get(x.kid.id)!.child?.wrapRequest, undefined, scene)
      assert.deepEqual(x.advanced, [x.kid.id], scene)
    } finally {
      await x.cleanup()
    }
  }
})

test('finish_child：分支上没有新改动时照常收尾，原目录不多出提交', async () => {
  const x = await setup()
  try {
    assert.equal((await x.m.submitMerge(x.kid.id, '', tests, false, handoff)).ok, true)
    const head = git(x.repo, 'rev-parse', 'HEAD').toString().trim()
    const r = await x.m.finishChild(x.parent, x.kid.id)
    assert.equal(r.ok, true, r.info)
    assert.match(r.info, /分支上没有新的改动/)
    assert.equal(git(x.repo, 'rev-parse', 'HEAD').toString().trim(), head)
    assert.equal(x.map.get(x.kid.id)!.child?.wrapRequest, undefined)
    assert.deepEqual(x.advanced, [x.kid.id])
  } finally {
    await x.cleanup()
  }
})

test('合并途中、父对话测试中、已经完成时都不重复收尾；合并途中子对话也不能再请求', async () => {
  const x = await setup()
  try {
    writeFileSync(path.join(x.wt.path, 'b.txt'), 'b\n')
    assert.equal((await x.m.submitMerge(x.kid.id, '', tests, false, handoff)).ok, true)
    x.m.merging.add(x.kid.id)
    const busy = await x.m.finishChild(x.parent, x.kid.id)
    assert.equal(busy.ok, false)
    assert.match(busy.info, /正在合并/)
    assert.match((await x.m.submitMerge(x.kid.id, '', tests, false, handoff)).info, /父对话正在合并你的分支/)
    x.m.merging.delete(x.kid.id)
    const kid = x.map.get(x.kid.id)!
    setChild(kid, { wrapRequest: { ...kid.child!.wrapRequest!, state: 'testing' } })
    assert.match((await x.m.finishChild(x.parent, x.kid.id)).info, /等结果，不要重复收尾/)
    kid.resolved = true
    const done = await x.m.finishChild(x.parent, x.kid.id)
    assert.equal(done.ok, true)
    assert.match(done.info, /已经完成了/)
    assert.deepEqual(x.integrated, [])
    // 别人名下的子对话不收
    const other = task({ id: 'other-root', title: '别的父对话' })
    assert.match((await x.m.finishChild(other, x.kid.id)).info, /找不到这个子对话/)
  } finally {
    await x.cleanup()
  }
})

test('共用目录的子对话：改了文件但没请求收尾时不收；请求过后验收标完成，不做 git 合并，认领收缩到改过的文件', async () => {
  const repo = project()
  const parent = task({ id: 'root', title: '父对话' })
  const kid = task({
    id: 'shared-kid',
    parentTaskId: 'root',
    title: '共用目录',
    steps: [review()],
    plans: [plan()],
    changes: [{ path: 'b.txt', add: 1, del: 0 }],
  })
  const x = rig(repo, [parent, kid])
  x.claims.claim('root', { taskId: kid.id, title: kid.title }, ['b.txt', 'c.txt'])
  const r = await x.m.finishChild(parent, kid.id)
  assert.equal(r.ok, false)
  assert.match(r.info, /改了 1 个文件，还没请求收尾/)
  assert.deepEqual(x.advanced, [])
  // 共用目录照样过评审、测试、交接；通过后请父对话「验收」而不是合回
  const sub = await x.m.submitMerge(kid.id, '', tests, false, handoff)
  assert.equal(sub.ok, true, sub.info)
  assert.match(sub.info, /已请父对话验收/)
  // 交了就不再改：声明了没碰的 c.txt 让出来，改过的 b.txt 留到父对话验收（completeChild 才放）
  assert.deepEqual(
    x.claims.list('root').map((c) => `${c.path}:${c.taskId}`),
    ['b.txt:shared-kid'],
  )
  assert.match(x.woke[0].text, /共用目录/)
  const ok = await x.m.finishChild(parent, kid.id)
  assert.equal(ok.ok, true, ok.info)
  assert.match(ok.info, /已验收并标完成/)
  assert.deepEqual(x.integrated, [])
  assert.deepEqual(x.advanced, [kid.id])
  assert.equal(x.map.get(kid.id)!.child?.wrapRequest, undefined)
})

test('共用目录的子对话：这一轮里刚用命令改完文件、改动清单还没刷新就请求收尾，照样要评审；没改文件的不用', async () => {
  const repo = project()
  const parent = task({ id: 'root', title: '父对话' })
  const kid = task({ id: 'fast-kid', parentTaskId: 'root', title: '改完就收尾', plans: [plan()] })
  const x = rig(repo, [parent, kid])
  x.s.live.set(kid.id, { task: kid, rev: 0 } as never)
  await beginTurnChanges(kid.id, repo, [], false)
  writeFileSync(path.join(repo, 'by-command.txt'), '脚本写的\n')
  const r = await x.m.submitMerge(kid.id, '', tests, false, handoff)
  assert.equal(r.ok, false, r.info)
  assert.match(r.info, /评审/)
  assert.deepEqual(
    kid.changes.map((c) => c.path),
    ['by-command.txt'],
  )
  // 只读排查：这一轮什么都没改，不要求评审
  const reader = task({ id: 'read-kid', parentTaskId: 'root', title: '只读排查', plans: [plan()] })
  x.map.set(reader.id, reader)
  x.s.live.set(reader.id, { task: reader, rev: 0 } as never)
  await beginTurnChanges(reader.id, repo, [], false)
  const ok = await x.m.submitMerge(reader.id, '', tests, false, handoff)
  assert.equal(ok.ok, true, ok.info)
})

/** git 项目里还在一轮里的子对话：命令改的文件要到一轮结束才记进消息。own 是在自己的独立分支里，不然和父对话共用目录 */
async function gitKid(own: boolean) {
  const x = await setup({ steps: [], ...(!own && { worktree: undefined }) })
  const { kid } = x
  const dir = own ? x.wt.path : x.repo
  ;(x.s as { taskDir: unknown }).taskDir = async (tk: TaskT) => (tk.id === kid.id ? dir : x.repo)
  x.s.live.set(kid.id, { task: kid, rev: 0 } as never)
  await beginTurnChanges(kid.id, dir, [], false)
  return {
    ...x,
    kid,
    dir,
    sh: (command: string) => execSync(command, { cwd: dir }),
    reviewed: async () => {
      const now = { snapshot: await gitSnapshot(dir), snapshotHead: await gitHead(dir) }
      const id = `kid/sub/r${kid.steps.length + 1}`
      kid.steps.push(TaskStep.parse({ ...review(), id, startedAt: new Date().toISOString(), ...now }))
    },
    wrap: (skip: string[] = []) =>
      x.m.submitMerge(
        kid.id,
        '',
        tests,
        false,
        handoff,
        skip.map((f) => ({ id: f, decision: 'skip' as const, reason: '只改了一行说明文字，没动代码' })),
      ),
    accept: () => x.m.finishChild(x.parent, kid.id),
  }
}

for (const own of [true, false])
  test(`git 项目${own ? '独立分支' : '共用目录'}：父对话收下以后，同一轮里只用命令又改了代码，照样要接着评审；没再改的不多拦`, async () => {
    const x = await gitKid(own)
    try {
      x.sh('echo 1 > a.lua && echo 说明 > b.md')
      await x.reviewed()
      x.sh('echo 又补一句 >> b.md')
      assert.match((await x.wrap()).info, /b\.md（\+1 -0）/)
      assert.equal((await x.wrap(['b.md'])).ok, true)
      assert.equal((await x.accept()).ok, true)
      const same = await x.wrap()
      assert.equal(same.ok, true, `收下时写明了不用再评的，不再问一遍：${same.info}`)
      assert.equal(x.kid.child?.accepted, true, '没再改过的，上次验收照旧作数')
      assert.equal((await x.accept()).ok, true)
      x.sh('sed -i s/1/2/ a.lua')
      const no = await x.wrap()
      assert.equal(no.ok, false, '以前当成「上次验收之后没再改过」放行')
      assert.match(no.info, /又改了 1 个文件.*a\.lua（\+1 -1）/)
      assert.equal(x.kid.child?.accepted, undefined, '退回以后上次验收不再作数：以前这一轮一结束还是凭它标完成')
      await x.reviewed()
      // 原来那份计划收下时已经做完了，看这部分的评审列在新的一份里
      x.kid.plans = [plan()]
      const ok = await x.wrap()
      assert.equal(ok.ok, true, ok.info)
      assert.equal((await x.accept()).ok, true)
      // 暂存区坏了，拍不了快照：不能当成没再改过
      const index = path.resolve(x.dir, git(x.dir, 'rev-parse', '--git-path', 'index').toString().trim())
      const good = readFileSync(index)
      writeFileSync(index, '坏的')
      const unread = await x.wrap()
      writeFileSync(index, good)
      assert.equal(unread.ok, false)
      assert.match(unread.info, /读不出上次评审之后改了哪些文件/)
    } finally {
      await x.cleanup()
    }
  })

for (const why of ['重新评审过', '写明了不用再评'])
  test(`git 项目共用目录：父对话收下以后又改、${why}再请收尾，要等父对话再收一次，不凭上次验收自己标完成`, async () => {
    const x = await gitKid(false)
    try {
      x.sh('echo 1 > a.lua && echo 说明 > b.md')
      await x.reviewed()
      assert.equal((await x.wrap()).ok, true)
      assert.equal((await x.accept()).ok, true)
      if (why === '重新评审过') {
        x.sh('sed -i s/1/2/ a.lua')
        await x.reviewed()
      } else x.sh('echo 又补一句 >> b.md')
      const ok = await x.wrap(why === '重新评审过' ? [] : ['b.md'])
      assert.equal(ok.ok, true, ok.info)
      assert.equal(x.kid.child?.wrapRequest?.state, 'requested')
      assert.equal(x.kid.child?.accepted, undefined)
    } finally {
      await x.cleanup()
    }
  })

test('独立分支：请求收尾之后、父对话合并之前又改的不在那次合并里，下一轮再请求时要看这部分', async () => {
  const x = await gitKid(true)
  try {
    x.sh('echo 1 > a.lua')
    await x.reviewed()
    assert.equal((await x.wrap()).ok, true)
    x.sh('sed -i s/1/2/ a.lua')
    const last = { id: 'm1', role: 'agent' as const, text: '已请父对话收尾', at: new Date().toISOString(), tools: [] }
    assert.equal((await x.accept()).ok, true)
    assert.equal(readText(path.join(x.repo, 'a.lua')), '1\n')
    // 这一轮到这里才结束：改动记在最后那句回复上，它说得比合并早
    x.kid.messages.push(TaskMessage.parse(last))
    await endTurnChanges(x.kid.id, (c) => (x.kid.messages.at(-1)!.turnChanges = c))
    await beginTurnChanges(x.kid.id, x.dir, [], false)
    const no = await x.wrap()
    assert.equal(no.ok, false, '以前看着像合回以后没再改过')
    assert.match(no.info, /a\.lua（\+1 -1）/)
  } finally {
    await x.cleanup()
  }
})

/** 不是 git 的共用目录里的子对话：改动按留底记，评审记下那一刻的标记（ADR 0112） */
async function keptKid(id: string) {
  const dir = mkdtempSync(path.join(tmpdir(), 'ap-merge-kept-'))
  const parent = task({ id: 'root', title: '父对话' })
  const kid = task({ id, parentTaskId: 'root', title: '共用目录', plans: [plan()] })
  const x = rig(dir, [parent, kid])
  x.s.live.set(kid.id, { task: kid, rev: 0 } as never)
  const hook = turnFilesHook({ taskId: id, cwd: dir, commands: true })
  const run = async (tool: object, work: () => void) => {
    const facts = { tool: { id: `${id}-${Math.random()}`, ...tool } } as never
    await hook.before(facts)
    work()
    await hook.after(facts)
  }
  await beginKeptTurn(id, dir, false)
  return {
    ...x,
    kid,
    parent,
    edit: async (f: string, text: string) => {
      await run({ kind: 'edit', name: 'Edit', input: {}, path: f, paths: [f] }, () =>
        writeFileSync(path.join(dir, f), text),
      )
      if (!kid.changes.some((c) => c.path === f)) kid.changes.push({ path: f, add: 1, del: 0 })
    },
    sh: (command: string) =>
      run({ kind: 'shell', name: 'Bash', input: { command }, path: '', paths: [] }, () => {
        execSync(command, { cwd: dir })
      }),
    /** 派一次评审、交了通过；over 改这一步记的 */
    reviewed: async (over: Record<string, unknown> = {}) => {
      const startedAt = new Date().toISOString()
      const { mark } = (await markReview(kid, dir))!
      const step = { ...review(), id: `kid/sub/r${kid.steps.length + 1}`, startedAt, snapshot: mark, ...over }
      kid.steps.push(TaskStep.parse(step))
    },
    wrap: () => x.m.submitMerge(id, '', tests, false, handoff),
  }
}

test('不是 git 的共用目录：评审之后没再改直接收；又改了、命令行改了都要接着评审；请求收尾后又改的父对话收不了', async () => {
  const x = await keptKid('kept-kid')
  await x.edit('a.lua', '1\n')
  await x.reviewed()
  await x.edit('a.lua', '1\n2\n')
  const no = await x.wrap()
  assert.equal(no.ok, false, '以前评审过一次就放行，后来再改也没人看')
  assert.match(no.info, /a\.lua（\+1 -0）/)
  assert.match(no.info, /resume 写 "kid\/sub\/r1"/)
  assert.equal(x.kid.plans[0].steps[1].status, 'running')
  await x.reviewed()
  await x.sh("node -e \"require('fs').appendFileSync('a.lua','3\\n')\"")
  assert.match((await x.wrap()).info, /a\.lua（\+1 -0）/, '脚本改了评审过的文件')
  await x.reviewed()
  const ok = await x.wrap()
  assert.equal(ok.ok, true, ok.info)
  await x.edit('b.lua', '顺手补一笔\n')
  const late = await x.m.finishChild(x.parent, x.kid.id)
  assert.equal(late.ok, false)
  assert.match(late.info, /请求收尾之后又改了 1 个文件[\s\S]*b\.lua/)
  assert.deepEqual(x.advanced, [])
  assert.match((await x.wrap()).info, /b\.lua/)
  await x.reviewed()
  assert.equal((await x.wrap()).ok, true)
  assert.equal((await x.m.finishChild(x.parent, x.kid.id)).ok, true)
})

test('不是 git 的共用目录：只用 sed 改文件的也要评审；接不上那次评审时整份再看，重新看过就能收', async () => {
  const x = await keptKid('sed-kid')
  writeFileSync(path.join(await x.s.taskDir(x.kid), 'a.lua'), '1\n')
  await x.sh('sed -i s/1/2/ a.lua')
  assert.match((await x.wrap()).info, /还没有真的派过「评审」/)
  // 旧版面板派的，没有记下那一刻
  await x.reviewed({ snapshot: '' })
  const lost = await x.wrap()
  assert.equal(lost.ok, false)
  assert.match(lost.info, /说不清：那次评审没有记下当时的内容.*整份再看一次/)
  assert.match(x.kid.plans[0].steps[1].note, /整份再看一次/)
  await x.reviewed()
  const ok = await x.wrap()
  assert.equal(ok.ok, true, ok.info)
})

test('不是 git 的共用目录：验收之后在同一轮里又改了，照样要接着评审，命令改的也算', async () => {
  const accepted = async (id: string) => {
    const x = await keptKid(id)
    await x.edit('a.lua', '1\n')
    await x.reviewed()
    assert.equal((await x.wrap()).ok, true)
    assert.equal((await x.m.finishChild(x.parent, x.kid.id)).ok, true)
    assert.match((await x.wrap()).info, /已请父对话验收/, '没再改的不用再评')
    return x
  }
  // 命令改的要到一轮结束才记进消息：以前这时候收尾被当成「上次验收之后没再改过」
  const sed = await accepted('after-sed')
  await sed.sh('sed -i s/1/2/ a.lua')
  assert.match((await sed.wrap()).info, /a\.lua（\+1 -1）/)
  assert.equal(sed.kid.child?.accepted, undefined, '退回以后不能凭上次验收标完成')
  // 父对话验收时子对话那一轮还没结束，接着改同一个文件：以前和验收之前的合成一步，看不出又改了
  const edit = await accepted('after-edit')
  await edit.edit('a.lua', '1\n2\n')
  assert.match((await edit.wrap()).info, /a\.lua（\+1 -0）/)
})

test('不是 git 的共用目录：一时读不出改了什么就先不收，说明原因，不当成没改', async () => {
  const x = await keptKid('busy-kid')
  const file = path.join(await x.s.taskDir(x.kid), 'a.lua')
  await x.edit('a.lua', '1\n')
  rmSync(file)
  // 自己指自己的链接：stat 报错，和文件正被别的程序占着一样读不出来
  symlinkSync(file, file)
  for (const r of [await x.wrap(), await x.m.finishChild(x.parent, x.kid.id)]) {
    assert.equal(r.ok, false)
    assert.match(r.info, /读不出这个对话改了哪些文件（.*ELOOP.*）：稍后再试一次/)
  }
})

test('认版本管理的两种办法对不上时（.git 在、git 用不了；git 仓库的子目录里放着 .p4ignore）：评审过的收得了尾，又改了的照样看得出', async () => {
  const x = await keptKid('odd-git')
  // 空的 .git：看目录像 git，git 命令却跑不了，改动按留底记（没装 git、不信任这个目录也是这样）
  mkdirSync(path.join(await x.s.taskDir(x.kid), '.git'))
  await x.edit('a.lua', '1\n')
  await x.reviewed()
  await x.edit('a.lua', '1\n2\n')
  assert.match((await x.wrap()).info, /a\.lua（\+1 -0）/)
  await x.reviewed()
  const kept = await x.wrap()
  assert.equal(kept.ok, true, kept.info)

  const dir = path.join(project(), 'Game')
  mkdirSync(dir)
  writeFileSync(path.join(dir, '.p4ignore'), 'Saved/\n')
  writeFileSync(path.join(dir, 'a.ts'), '1\n')
  const at = new Date().toISOString()
  const step = { ...review(), startedAt: at, snapshot: await gitSnapshot(dir), snapshotHead: await gitHead(dir) }
  const kid = task({
    id: 'odd-p4',
    parentTaskId: 'root',
    title: '共用目录',
    plans: [plan()],
    changes: [{ path: 'a.ts', add: 1, del: 0 }],
    steps: [step],
  })
  const y = rig(dir, [task({ id: 'root', title: '父对话' }), kid])
  const git = await y.m.submitMerge(kid.id, '', tests, false, handoff)
  assert.equal(git.ok, true, git.info)
})

test('UE 共用目录的子对话（用户 2026-11-04 报）：没拿到这次改动的编译通过不能请求验收；父对话漏写 children 时面板按申请补上，结果推回子对话', async () => {
  const repo = project()
  // 编译步骤只管 C++：改了 .cpp 才要编译
  const ue = TestStep.parse({ id: 'ue', name: '编译', command: 'Build.bat Game Win64 Development', merge: true })
  const parent = task({ id: 'root', title: '父对话' })
  const kid = task({
    id: 'ue-kid',
    parentTaskId: 'root',
    title: '改角色移动',
    steps: [review()],
    plans: [plan()],
    testSteps: [ue],
    changes: [{ path: 'Source/Game/Move.cpp', add: 3, del: 1 }],
  })
  const x = rig(repo, [parent, kid])
  const submit = () => x.m.submitMerge(kid.id, '', '编译通过', true, handoff)
  // 1. 没申请过编译：面板直接拒（硬约束，不靠提示词）
  assert.match((await submit()).info, /还没申请过编译/)
  // 2. 申请了：记在子对话上，父对话收到编译申请；结果出来之前照样拒
  assert.equal((await x.m.childRequestBuild(x.map.get(kid.id)!, '改了 Move.cpp')).ok, true)
  assert.equal(x.map.get(kid.id)!.child?.buildAsk?.state, 'asked')
  assert.match(x.woke.at(-1)!.text, /【编译申请】/)
  assert.match((await submit()).info, /编译还没出结果/)
  // 3. 父对话申请编译时漏了 children：面板按「谁申请过还没编」补上
  const pr = await x.m.parentRequestBuild(parent, { testSteps: [ue], wslDistro: '' } as never, '编 Move.cpp', [])
  assert.equal(pr.ok, true, pr.info)
  assert.match(pr.info, /children 没写，面板按申请补上了：「改角色移动」/)
  assert.equal(x.map.get(kid.id)!.child?.buildAsk?.state, 'building')
  // 4. 编译跑完：按子对话上的记录推回给它（没在等收尾，照常叫醒它）
  const tail = await forwardBuildResult(
    x.s,
    { id: pr.id!, state: 'done', taskId: 'root' },
    'UE 编译：编译 跑完了：成功',
  )
  assert.equal(tail, '')
  assert.equal(x.map.get(kid.id)!.child?.buildAsk?.state, 'passed')
  assert.match(x.toChild.at(-1)!.text, /【父对话编译结果】UE 编译：编译 跑完了：成功/)
  // 5. 编译通过：能请求验收了（rig 的后台命令表不分对话，把这条编译标成跑完）
  for (const j of x.jobs) j.state = 'done'
  const ok = await submit()
  assert.equal(ok.ok, true, ok.info)
  // 6. 通过之后又改了 C++：要重新编译
  const k = x.map.get(kid.id)!
  setChild(k, { wrapRequest: undefined })
  k.changes = [{ path: 'Source/Game/Move.cpp', add: 5, del: 1 }]
  assert.match((await submit()).info, /编译通过之后又改了要编译的文件/)
})

test('编译通过时子对话已经在等收尾：不叫醒它（叫醒会作废收尾请求），只记一行，并在父对话的结果里点名 finish_child；失败照常退回它修', async () => {
  const repo = project()
  const building = (id: string, job: string, over: Record<string, unknown> = {}) =>
    task({
      id,
      parentTaskId: 'root',
      title: id,
      child: { buildAsk: { state: 'building', at, sig: 's', jobs: [job] }, ...over },
    })
  const waiting = building('wait-kid', 'j1', { wrapRequest: { state: 'requested', at } })
  const broken = building('bad-kid', 'j2', { wrapRequest: { state: 'requested', at } })
  const x = rig(repo, [task({ id: 'root', title: '父对话' }), waiting, broken])
  const tail = await forwardBuildResult(x.s, { id: 'j1', state: 'done', taskId: 'root' }, '编译成功')
  assert.match(
    tail,
    /子对话「wait-kid」（id wait-kid）申请的编译通过了，它已经请你收尾、正在等你：.*调用 finish_child（id wait-kid）/,
  )
  assert.equal(x.toChild.length, 0, '不叫醒它')
  const w = x.map.get('wait-kid')!
  assert.equal(w.child?.wrapRequest?.state, 'requested', '收尾请求还在')
  assert.match(w.messages.at(-1)!.text, /编译通过：编译成功\n你已经请父对话验收/)
  // 失败：照常叫醒它去修（它的收尾请求本来就该作废）
  assert.equal(await forwardBuildResult(x.s, { id: 'j2', state: 'failed', taskId: 'root' }, '编译失败：C2065'), '')
  assert.equal(x.map.get('bad-kid')!.child?.buildAsk?.state, 'failed')
  assert.match(x.toChild.at(-1)!.text, /【父对话编译结果】编译失败：C2065/)
})
