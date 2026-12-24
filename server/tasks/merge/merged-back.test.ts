/**
 * 用户在页面上点「合并」收下一个做完、停着的子对话（或者自己用 git 合回去）：
 * - 排在它后面的子对话（create_conversation 的 after）、等它「合回」的对话马上开始，不用等父对话继续；只启动一次；
 * - 它自己不收口、不删分支，用户还能接着在里面改；
 * - 还差别的（计划、诊断、提问、后台命令没完，又开工了，用户暂停的）合回了也不放行；
 * - 排在后面的启动不起来，要在父对话里说。
 * 真仓库 + 真服务端接口，CLI 用 scripts/fake-cli。
 * 运行：npx tsx --test server/tasks/merge/merged-back.test.ts
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import type { ChildRow } from '../../../shared/children/row.ts'

for (const k of Object.keys(process.env)) if (k.startsWith('GIT_')) delete process.env[k]
const dir = mkdtempSync(path.join(tmpdir(), 'merged-back-'))
const calls = path.join(dir, 'calls.jsonl')
Object.assign(process.env, {
  AGENT_PANEL_DATA: path.join(dir, 'data'),
  FAKE_CLI_LOG: calls,
  FAKE_NO_OUTPUT_FILE: '1',
  FAKE_TURN_MS: '20',
})

const { createTaskStore } = await import('../store.ts')
const { tasksApi } = await import('../index.ts')
const { afterBranchMerged } = await import('./merged-back.ts')
const { newTask } = await import('../../../shared/task.ts')
const { afterWait, waitingAfter } = await import('../../../shared/children/after.ts')
const { activeWait, ConvWait } = await import('../../../shared/conv-watch/index.ts')
const { Project } = await import('../../../shared/schema.ts')
const { Settings } = await import('../../../shared/settings-schema.ts')
const { saveSettings } = await import('../../settings.ts')
const { setLang } = await import('../../../shared/i18n.ts')
const { createWorktree } = await import('../../exec/worktree.ts')
const { pageEventsApi } = await import('../../page-events.ts')
const { openPage } = await import('../push/test-kit.ts')
setLang('zh')
const command = path.resolve(import.meta.dirname, '../../../scripts/fake-cli/fake-cli.mjs')
await saveSettings(Settings.parse({ language: 'zh', clis: { claude: { enabled: true, command } } }))

const repo = path.join(dir, 'repo')
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
mkdirSync(repo)
git(repo, 'init', '-q', '-b', 'dev')
git(repo, 'config', 'user.name', 't')
git(repo, 'config', 'user.email', 't@t')
git(repo, 'commit', '-q', '--allow-empty', '-m', 'init')

const at = '2026-10-01T00:00:00.000Z'
const store = createTaskStore()
const add = (id: string, more: object = {}) =>
  store.create({
    ...newTask({ projectId: 'p', mode: 'chat', prompt: id } as never, undefined, '', id),
    id,
    title: id,
    status: 'done',
    messages: [{ id: 'u1', role: 'user', agentId: '', step: '', text: `派单 ${id}`, tools: [], at }],
    ...more,
  } as never)
const commit = (cwd: string, name: string) => {
  writeFileSync(path.join(cwd, name), name)
  git(cwd, 'add', '.')
  git(cwd, 'commit', '-qm', name)
}
const from = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, waitMs: 0 }
const turn = { ...from, id: 't1', title: '改', agentId: '', status: 'done', startedAt: at, endedAt: at, from }
/** 在独立分支里提交过一个文件、说完这一轮停着的子对话，和排在它后面还没开始的那个（next-<id>） */
async function pair(id: string, more: object = {}, next: object = {}) {
  const worktree = await createWorktree(repo, id, id)
  commit(worktree.path, `${id}.txt`)
  await add(id, { parentTaskId: 'parent', worktree, turns: [turn], turnDoneAt: at, ...more })
  await add(`next-${id}`, {
    parentTaskId: 'parent',
    status: 'stopped',
    stopReason: 'after',
    watch: { waits: [afterWait([{ id, title: id }], at)] },
    ...next,
  })
  return worktree
}
const step = (id: string, status: string, more: object = {}) => ({ id, title: id, status, ...more })
const plan = (...steps: object[]) => ({ plans: [{ id: 'p1', title: '', createdAt: at, doneAt: '', steps }] })
const waitKid = (ref: string) =>
  step(`w-${ref}`, 'waiting', { waits: [{ kind: 'child', ref, title: ref, at, state: 'waiting' }] })
await add('parent', {
  status: 'stopped',
  stopReason: 'user',
  ...plan(waitKid('kid'), waitKid('planned'), waitKid('by-hand'), step('last', 'pending')),
})
const kid = await pair('kid')
// 计划里只剩「合回」这一步：自己用 git 合回去的没人会替它标完成
const planned = await pair('planned', plan(step('s1', 'done'), step('s2', 'pending', { wrapUp: 'merge' })))
const byHand = await pair('by-hand')
await pair('lost', {}, { projectId: 'gone' })
const left = {
  'half-plan': plan(step('s1', 'done'), step('s2', 'pending')),
  asking: { child: { parentAsks: [{ id: 'q1', question: '用哪个？' }] } },
  paused: { status: 'stopped', stopReason: 'user' },
  diagnosing: { bug: { kind: 'report', diagnoses: [] } },
}
for (const [id, more] of Object.entries(left)) await pair(id, more)
await pair('idle')
const again = await pair('again', plan(step('s1', 'done'), step('s2', 'pending')))
const wait = (id: string) => ({
  watch: {
    waits: [
      ConvWait.parse({ id: `w-${id}`, targets: [{ id, title: id }], until: ['merged'], since: at, then: 'wake' }),
    ],
  },
})
await add('watcher', wait('kid'))
await add('watch-half', wait('half-plan'))
await store.flushAll()

const api = tasksApi({
  agents: { list: async () => [], get: async () => null },
  workflows: { list: async () => [], get: async () => null },
  projectCategories: { list: async () => [], get: async () => null },
  projects: {
    list: async () => [],
    get: async (id: string) =>
      id === 'p' ? Project.parse({ id, name: '项目', path: repo, createdAt: at, updatedAt: at }) : null,
  },
} as never)
await api.ready()

const send = (method: string, url: string, body: object = {}) =>
  api.routes.request(url, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
const post = (url: string) => send('POST', url)
const get = async (id: string) => (await api.get(id))!
const merge = async (id: string) => assert.equal((await post(`/${id}/worktree/merge`)).status, 200, id)
/** 交给 CLI 的话里带着这一句的有几次 */
const asked = (text: string) =>
  existsSync(calls)
    ? readFileSync(calls, 'utf8')
        .split('\n')
        .filter((l) => l.includes(text)).length
    : 0
async function until(what: string, ok: () => Promise<boolean> | boolean) {
  for (let i = 0; i < 200; i++) {
    if (await ok()) return
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error(`等不到：${what}`)
}
const started = (id: string) => until(`${id} 开始`, () => asked(`派单 ${id}`) > 0)

test('页面上点「合并」：排在后面的、等它合回的马上开始；它自己不收口、分支和目录都留着', async () => {
  await merge('kid')
  await started('next-kid')
  await until('等它合回的被叫醒', async () => !activeWait(await get('watcher')))
  assert.equal((await get('watcher')).watch!.waits[0].state, 'met')
  const tk = await get('kid')
  assert.ok(tk.mergedAt)
  assert.deepEqual([tk.resolved ?? false, tk.worktree!.state, existsSync(kid.path)], [false, 'active', true])
})

test('自己用 git 合回去的：面板查分支状态时认出来，同样放行，父计划那一步跟着完成', async () => {
  // 没重启过的：这一轮说完就是「做完了」，不是面板收成的「已中断」（起服务时上面几个都收成了已中断）
  Object.assign(await get('by-hand'), { status: 'done', stopReason: undefined })
  assert.equal((await send('PATCH', '/by-hand', { pinned: true })).status, 200)
  // 父对话刚看过子对话列表：手上那份 git 结果还是合之前的，不能拿它说「没合回」
  const rows = async () => (await (await api.routes.request('/parent/children')).json()) as ChildRow[]
  await until('列表查过分支', async () => (await rows()).find((x) => x.id === 'by-hand')?.unmerged === true)
  const seen = async () => (await get('by-hand')).mergedAt
  // 正开着它的页面：没在执行的对话，认出合回以后也要推给它，不然卡片上一直是「撤销」
  const events = pageEventsApi()
  const page = await openPage((url, init) =>
    url.startsWith('/app/') ? events.request(url.slice(4), init) : api.routes.request(url.slice(6), init),
  )
  await page.watch('by-hand')
  assert.equal((await page.push())?.kind, 'full')
  for (const [id, wt] of [
    ['planned', planned],
    ['by-hand', byHand],
  ] as const) {
    git(repo, 'merge', '-q', '--no-edit', wt.branch)
    await api.routes.request(`/${id}/worktrees`)
    await started(`next-${id}`)
  }
  const steps = (await get('parent')).plans!.at(-1)!.steps.map((x) => [x.id, x.status])
  assert.deepEqual(steps, [
    ['w-kid', 'done'],
    ['w-planned', 'done'],
    ['w-by-hand', 'done'],
    ['last', 'pending'],
  ])
  // 每次打开页面都会查一遍：不当成又合了一次
  const first = await seen()
  assert.ok(first)
  let pushed = await page.push('a', 3000)
  while (pushed?.kind === 'patch' && !('change' in pushed && pushed.change?.set.mergedAt))
    pushed = await page.push('a', 3000)
  await page.close()
  assert.ok(pushed, '页面上还是没合回的样子')
  await api.routes.request('/by-hand/worktrees')
  assert.equal(await seen(), first)
  assert.equal(asked('派单 next-by-hand'), 1)
})

test('计划、提问、诊断还没完的，用户自己暂停的：合回了也不放行', async () => {
  for (const id of Object.keys(left)) await merge(id)
  await new Promise((r) => setTimeout(r, 600))
  for (const id of Object.keys(left)) {
    assert.equal((await get(id)).mergedAt, undefined, id)
    assert.ok(waitingAfter(await get(`next-${id}`)), id)
  }
  assert.ok(activeWait(await get('watch-half')))
})

test('后台命令还在跑、正在启动、又开工了的：合回了也不放行；进程留着等下一句的照样放行', async () => {
  const working = { ...(await get('idle')), status: 'running', working: true }
  const waiting = { ...working, working: false, awaitingUser: true }
  const cases: [string, boolean, object][] = [
    ['什么都不差', true, {}],
    [
      '进程留着等下一句',
      true,
      { task: waiting, live: new Map([['idle', { task: waiting, done: Promise.resolve() }]]) },
    ],
    ['后台命令还在跑', false, { pendingJobs: () => 1 }],
    ['在启动队列里', false, { startQueue: new Set(['idle']) }],
    ['占住了执行位、还在启动', false, { live: new Map([['idle', {}]]) }],
    ['这一轮还在跑', false, { task: working }],
    ['已经被收口、分支删掉了', false, { task: { ...(await get('idle')), worktree: { state: 'merged' } } }],
  ]
  for (const [name, ok, { task = await get('idle'), ...more }] of cases as [string, boolean, { task?: object }][]) {
    const freed: string[] = []
    let saved: { mergedAt?: string } | null = null
    await afterBranchMerged(
      {
        live: new Map(),
        startQueue: new Set(),
        pendingJobs: () => 0,
        releaseAfter: async (id: string) => void freed.push(id),
        store: {
          get: async (id: string) => (id === 'idle' ? task : null),
          edit: async (_: string, change: (x: object) => object | null) => (saved = change({ ...task })),
        },
        ...more,
      } as never,
      'idle',
      'page',
    )
    assert.deepEqual([freed, !!(saved as { mergedAt?: string } | null)?.mergedAt], [ok ? ['parent'] : [], ok], name)
  }
})

test('合的时候计划还没做完，做完又合一次：这一次才放行，之后再合也只启动过一次', async () => {
  await merge('again')
  assert.ok(waitingAfter(await get('next-again')))
  commit(again.path, 'again-2.txt')
  const tk = await get('again')
  tk.plans![0].steps[1].status = 'done'
  await merge('again')
  await started('next-again')
  const first = (await get('again')).mergedAt!
  commit(again.path, 'again-3.txt')
  await merge('again')
  assert.ok((await get('again')).mergedAt! > first, '记的是最近一次合回的时间')
  await new Promise((r) => setTimeout(r, 300))
  assert.equal(asked('派单 next-again'), 1)
})

test('排在后面的启动不起来：在父对话里说清楚，不悄悄过去；同一件事只说一次', async () => {
  const alerts = async () =>
    (await get('parent')).messages.filter((m) => m.alert && m.text.includes('排在后面的子对话'))
  await merge('lost')
  await until('父对话里的提醒', async () => (await alerts()).length > 0)
  await merge('lost')
  await new Promise((r) => setTimeout(r, 300))
  assert.equal((await alerts()).length, 1)
  assert.match((await alerts())[0].alert!.detail ?? '', /next-lost/)
})

test('父对话之后继续：把它收口，排在后面的不会再启动一次', async () => {
  await until('next-kid 说完', async () => (await get('next-kid')).status !== 'running')
  assert.equal((await post('/parent/resume')).status, 200)
  await until('kid 收口', async () => !!(await get('kid')).resolved)
  await until('父对话说完', async () => (await get('parent')).status !== 'running')
  assert.equal(asked('派单 next-kid'), 1)
})
