/**
 * 接口取出对话之后要等 git、联网，等的时候用户又改了名、置顶、发了话、开了新的一轮：等完写回一样都不能丢，
 * 也不能回了「成功」其实没生效。这里把「等」卡在读项目目录、读角色那一步上，等的时候做的事次次都落在中间。
 * 存储本身的合并见 store-same.test.ts、slot.test.ts，真服务端 + 假 CLI 的见 scripts/e2e/16-shared-dir.mjs。
 * 运行：npx tsx --test server/tasks/after-wait.test.ts
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import type { Context } from 'hono'
import type { Task as TaskT } from '../../shared/schema.ts'

const dir = mkdtempSync(path.join(tmpdir(), 'after-wait-'))
process.env.AGENT_PANEL_DATA = path.join(dir, 'data')

const { createTaskStore } = await import('./store.ts')
const { tasksApi } = await import('./index.ts')
const { createQuotaResume } = await import('./quota-resume.ts')
const { historyRoutes } = await import('./routes/actions/history.ts')
const { revertRoutes } = await import('./routes/actions/revert.ts')
const { sendRoute } = await import('./routes/conversation/send.ts')
const { newTask } = await import('../../shared/task.ts')
const { TaskData, TaskMessage } = await import('../../shared/schema.ts')
const { Settings } = await import('../../shared/settings-schema.ts')
const { saveSettings } = await import('../settings.ts')
const { setLang } = await import('../../shared/i18n.ts')
setLang('zh')

const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')))
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, env, encoding: 'utf8' }).trim()

/** 卡住下一次读：arm 之后第一次来读的停在那里，hit 等到它停住，open 放行 */
function gate() {
  let armed: { hit: () => void; wait: Promise<void> } | null = null
  return {
    arm() {
      let open = () => {}
      let hit = () => {}
      const wait = new Promise<void>((r) => (open = r))
      const reached = new Promise<void>((r) => (hit = r))
      armed = { hit, wait }
      return { reached, open }
    },
    async pass() {
      const now = armed
      armed = null
      now?.hit()
      await now?.wait
    },
  }
}

const repos = new Map<string, string>()
const door = gate()
const empty = { list: async () => [], get: async () => null }
const at = '2026-01-01T00:00:00.000Z'
const msg = (id: string, role: 'user' | 'agent', more: object = {}) =>
  TaskMessage.parse({ id, role, text: id, at, ...more })

const seed = createTaskStore()
/** 一个停着的项目对话，项目是刚建的 git 仓库 */
async function conv(id: string, more: (repo: string) => object = () => ({})) {
  const repo = path.join(dir, id)
  mkdirSync(repo)
  git(repo, 'init', '-q', '-b', 'dev')
  writeFileSync(path.join(repo, 'a.txt'), '一\n')
  git(repo, 'add', '.')
  git(repo, 'commit', '-q', '-m', 'init')
  repos.set(id, repo)
  await seed.create({
    ...newTask({ projectId: id, mode: 'chat', prompt: id } as never, undefined, '', id),
    id,
    status: 'done',
    title: '原标题',
    messages: [msg('u1', 'user'), msg('a1', 'agent')],
    ...more(repo),
  })
  return repo
}
const isolated = await conv('iso-edit')
const busy = await conv('iso-busy')
const gone = await conv('iso-gone')
/** 这一轮把 a.txt 从「一」改成了「二」 */
const changed = (repo: string) => {
  const from = git(repo, 'rev-parse', 'HEAD')
  writeFileSync(path.join(repo, 'a.txt'), '二\n')
  git(repo, 'commit', '-q', '-am', 'turn')
  const turnChanges = {
    spans: [{ from, to: git(repo, 'rev-parse', 'HEAD') }],
    files: [{ path: 'a.txt', add: 1, del: 1 }],
  }
  return { messages: [msg('u1', 'user'), msg('a1', 'agent'), msg('u2', 'user'), msg('a2', 'agent', { turnChanges })] }
}
const reverted = await conv('undo-edit', changed)
await conv('rewind-edit', changed)
const running = await conv('rewind-busy', changed)
await conv('rewind-open', changed)
const closing = await conv('revert-closing', (repo) => ({
  ...changed(repo),
  baseRef: git(repo, 'rev-parse', 'HEAD~1'),
  changes: [{ path: 'a.txt', add: 1, del: 1 }],
}))
await conv('model-edit')
// 上次没收好：记录还写着执行中，其实没在跑。读出来是一份纠正过状态的拷贝（read.ts 的 idleTask）
await conv('bug-orphan', () => ({ status: 'running' }))
await conv('solve-parent')
await conv('solve-kid', () => ({ projectId: 'solve-parent', parentTaskId: 'solve-parent' }))
await seed.flushAll()

const app = tasksApi({
  agents: {
    ...empty,
    list: async () => {
      await door.pass()
      return []
    },
  },
  workflows: empty,
  projectCategories: empty,
  projects: {
    list: async () => [],
    get: async (id: string) => {
      await door.pass()
      return { id, name: '项目', path: repos.get(id) }
    },
  },
} as never)
const send = (url: string, method: string, body: object = {}) =>
  app.routes.request(url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
const read = async (id: string) => (await app.get(id))!
const ids = (tk: TaskT) => tk.messages.map((m) => m.id)
const errorOf = async (r: Response) => ((await r.json()) as { error: string }).error

/** 等的时候连着改两次：以前第一次改在接口手里那份上、第二次改在换掉的新对象上，只改一次看不出丢没丢 */
async function edit(id: string) {
  assert.equal((await send(`/${id}`, 'PATCH', { pinned: true })).status, 200)
  assert.equal((await send(`/${id}`, 'PATCH', { title: '用户改的名字' })).status, 200)
}

/** 发请求，等它停在中间时做 during，再放行 */
async function between(req: () => Response | Promise<Response>, during: () => Promise<void>) {
  const g = door.arm()
  const res = Promise.resolve(req())
  await g.reached
  await during()
  g.open()
  return res
}
/** 主目录之外登记的独立目录、主分支之外的分支：没开成的一个都不能留 */
const extra = (repo: string) => ({
  dirs: git(repo, 'worktree', 'list', '--porcelain').split('\n\n').filter(Boolean).length - 1,
  branches: git(repo, 'branch', '--format=%(refname:short)')
    .split('\n')
    .filter((b) => b !== 'dev'),
})

test('开独立分支的时候改名、置顶：分支开好了，改名和置顶也都在', async () => {
  const r = await between(
    () => send('/iso-edit/isolate', 'POST'),
    async () => {
      await edit('iso-edit')
    },
  )
  assert.equal(r.status, 200)
  await app.flush()
  for (const tk of [await read('iso-edit'), (await createTaskStore().get('iso-edit'))!]) {
    assert.equal(tk.title, '用户改的名字')
    assert.equal(tk.pinned, true)
    assert.equal(tk.worktree?.state, 'active')
    assert.ok(tk.baseRef, '改动从分支开出的那一刻算起')
  }
  assert.equal(extra(isolated).dirs, 1)
})

test('开独立分支的时候又开始执行：说明没开，对话还在原目录，刚建的目录和分支不留下', async () => {
  const r = await between(
    () => send('/iso-busy/isolate', 'POST'),
    async () => {
      const tk = await read('iso-busy')
      tk.working = true
      tk.messages.push(msg('u2', 'user'))
    },
  )
  assert.equal(r.status, 409)
  assert.match(await errorOf(r), /又开始执行了.*没有开/)
  const tk = await read('iso-busy')
  assert.equal(tk.worktree ?? null, null)
  assert.deepEqual(ids(tk), ['u1', 'a1', 'u2'])
  assert.deepEqual(extra(busy), { dirs: 0, branches: [] })
  // 这一轮结束后再开就能开：没有残留挡着同名的分支和目录
  tk.working = false
  assert.equal((await send('/iso-busy/isolate', 'POST')).status, 200)
  assert.equal(extra(busy).dirs, 1)
})

test('开独立分支的时候对话被删了：不留没人用的目录和分支', async () => {
  const r = await between(
    () => send('/iso-gone/isolate', 'POST'),
    async () => {
      assert.ok((await send('/iso-gone', 'DELETE')).ok)
      assert.ok((await send('/iso-gone/permanent', 'DELETE')).ok)
    },
  )
  assert.equal(r.status, 404)
  assert.deepEqual(extra(gone), { dirs: 0, branches: [] })
})

test('换模型、读角色的时候改了名、置顶、又说了话：都在，模型也换了', async () => {
  const r = await between(
    () => send('/model-edit', 'PATCH', { model: 'other' }),
    async () => {
      await edit('model-edit')
      ;(await read('model-edit')).messages.push(msg('u2', 'user'))
    },
  )
  assert.equal(r.status, 200)
  const tk = await read('model-edit')
  assert.equal(tk.model, 'other')
  assert.equal(tk.title, '用户改的名字')
  assert.equal(tk.pinned, true)
  assert.ok(ids(tk).includes('u2'))
})

test('发 /bug、读角色的时候改了名、置顶、记进新消息：标成了 Bug，这些都在', async () => {
  const live = new Map()
  const routes = sendRoute({
    store: seed,
    live,
    deps: {
      agents: {
        list: async () => {
          await door.pass()
          return []
        },
      },
    },
    settleAskFromChild: async () => {},
    convWatch: { userNote: () => '' },
    runningConv: () => undefined,
    followUp: async (id: string) => (await seed.get(id))!,
    bad: (c: Context, error: string, status = 400) => c.json({ error }, status as 400),
  } as never)
  const r = await between(
    () =>
      routes.request('/bug-orphan/messages', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: '/bug 一点就崩' }),
      }),
    async () => {
      await seed.edit('bug-orphan', { title: '用户改的名字' })
      await seed.edit('bug-orphan', (x) => ({ pinned: true, messages: [...x.messages, msg('u2', 'user')] }))
    },
  )
  assert.equal(r.status, 200, await r.clone().text())
  const tk = (await seed.get('bug-orphan'))!
  assert.equal(tk.bug?.kind, 'report')
  assert.equal(tk.title, '用户改的名字')
  assert.equal(tk.pinned, true)
  assert.deepEqual(ids(tk), ['u1', 'a1', 'u2'])
})

test('点「解决」、上报父对话的时候用户又交代了一句：正在跑的这一轮不会又标成已完成', async () => {
  const r = await between(
    () => send('/solve-kid', 'PATCH', { resolved: true }),
    async () => {
      const tk = await read('solve-kid')
      assert.equal(tk.resolved, true, '停在上报父对话那一步：已经标完成了')
      // 新的一轮开始时做的事（见 run.ts 的 followUp）
      Object.assign(tk, { resolved: false, working: true })
      tk.messages.push(msg('u2', 'user'))
    },
  )
  assert.equal(r.status, 200)
  const tk = await read('solve-kid')
  assert.equal(tk.resolved, false)
  assert.equal(tk.working, true)
  assert.ok(ids(tk).includes('u2'))
  tk.working = false
  assert.equal((await send('/solve-kid', 'PATCH', { resolved: true })).status, 200)
  assert.equal((await read('solve-kid')).resolved, true, '这一轮结束后再点照样能标')
})

test('撤销一轮的改动时改了名、置顶、记进新消息：撤销标记和这些都在', async () => {
  const r = await between(
    () => send('/undo-edit/turn-revert', 'POST', { msg: 'a2' }),
    async () => {
      await edit('undo-edit')
      ;(await read('undo-edit')).messages.push(msg('u3', 'user'))
    },
  )
  assert.equal(r.status, 200)
  assert.equal(readFileSync(path.join(reverted, 'a.txt'), 'utf8'), '一\n')
  const tk = await read('undo-edit')
  assert.equal(tk.title, '用户改的名字')
  assert.equal(tk.pinned, true)
  assert.deepEqual(ids(tk), ['u1', 'a1', 'u2', 'a2', 'u3'])
  assert.ok(tk.messages[3].turnChanges?.revertedAt)
})

test('撤回到一条消息时改了名、置顶：对话截到那条之前，改的都还在', async () => {
  const r = await between(
    () => send('/rewind-edit/rewind', 'POST', { messageId: 'u2', files: true }),
    async () => {
      await edit('rewind-edit')
    },
  )
  assert.equal(r.status, 200)
  const tk = await read('rewind-edit')
  assert.equal(tk.title, '用户改的名字')
  assert.equal(tk.pinned, true)
  assert.deepEqual(ids(tk), ['u1', 'a1'])
})

test('等额度恢复：读设置、查用量的时候用户自己接手了，不替他换模型', async () => {
  await saveSettings(
    Settings.parse({ language: 'zh', quotaResume: { fallback: true, order: [{ cli: 'codex', model: 'other' }] } }),
  )
  const failed = () =>
    seed.create(
      TaskData.parse({
        projectId: '',
        title: '额度',
        mode: 'chat',
        status: 'failed',
        messages: [
          msg('u1', 'user'),
          TaskMessage.parse({
            id: 'e1',
            role: 'system',
            text: '额度用完',
            error: true,
            alert: { kind: 'quota', level: 'error', detail: '额度用完' },
            at,
          }),
        ],
      }),
    )
  const live = new Map()
  const resumed: string[] = []
  const { quotaAfterFail } = createQuotaResume(
    {
      store: seed,
      live,
      shuttingDown: false,
      deps: {
        agents: {
          list: async () => {
            await door.pass()
            return []
          },
        },
      },
      routes: {
        request: async (url: string, o: RequestInit) => (resumed.push(`${url} ${o.body}`), new Response('{}')),
      },
    } as never,
    async () => [{ id: 'codex', enabled: true, installed: true }] as never,
  )
  const run = async (id: string, during: () => Promise<void> | void) => {
    const g = door.arm()
    const done = quotaAfterFail(id)
    await g.reached
    await during()
    g.open()
    await done
    return (await seed.get(id))!
  }

  const alone = await failed()
  const moved = await run(alone.id, () => {})
  assert.deepEqual(
    moved.quotaResume?.swaps?.map((x) => x.to),
    [{ cli: 'codex', model: 'other' }],
    '没人接手：按备用顺序换',
  )
  // 带上 auto：不是用户点的「继续」，计划停在「先问用户」的不解除
  assert.deepEqual(resumed, [`/${alone.id}/resume {"auto":true}`])

  // 用户发了话、又跑起来了
  const taken = await failed()
  const mine = await run(taken.id, async () => {
    const tk = (await seed.get(taken.id))!
    tk.messages.push(msg('u2', 'user'))
    tk.status = 'running'
    live.set(tk.id, { task: tk })
  })
  assert.equal(mine.quotaResume, undefined)
  assert.equal(mine.status, 'running')
  assert.deepEqual(ids(mine), ['u1', 'e1', 'u2'])

  // 用户自己换了模型，还没发
  const picked = await failed()
  const own = await run(picked.id, async () => void (await seed.edit(picked.id, { model: 'mine' })))
  assert.equal(own.model, 'mine')

  // 用户点了「解决」：不要它了，不替他接着跑
  const solved = await failed()
  await run(solved.id, async () => void (await seed.edit(solved.id, { resolved: true })))
  assert.equal(resumed.length, 1, '用户接手的都没有替他继续')
})

test('撤回时又开始执行：对话不截，已经退回的文件照实记上，这一轮结束后再撤一次能撤', async () => {
  // 占执行位要起 CLI：这一条直接用路由配一个假的执行位
  const live = new Map()
  const routes = historyRoutes({
    store: seed,
    live,
    taskDir: async () => {
      await door.pass()
      return running
    },
    bad: (c: Context, error: string, status = 400) => c.json({ error }, status as 400),
  } as never)
  const rewind = () =>
    routes.request('/rewind-busy/rewind', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ messageId: 'u2', files: true }),
    })
  const now = async () => (await seed.get('rewind-busy'))!
  const r = await between(rewind, async () => void live.set('rewind-busy', { task: await now(), stop: false, rev: 0 }))
  assert.equal(r.status, 409)
  assert.match(await errorOf(r), /文件已经退回，对话没有撤回/)
  assert.deepEqual(ids(await now()), ['u1', 'a1', 'u2', 'a2'])
  assert.ok((await now()).messages[3].turnChanges?.revertedAt)
  assert.equal(readFileSync(path.join(running, 'a.txt'), 'utf8'), '一\n')
  live.clear()
  assert.equal((await rewind()).status, 200)
  assert.deepEqual(ids(await now()), ['u1', 'a1'])
})

test('开着对话页、说完停在等下一句（进程还留着）：能撤回，先把等着的进程关掉；这一轮还在跑就不行', async () => {
  const live = new Map()
  const closed: string[] = []
  const routes = historyRoutes({
    store: seed,
    live,
    taskDir: async () => repos.get('rewind-open'),
    closeWaiting: async (id: string) => void (closed.push(id), live.delete(id)),
    bad: (c: Context, error: string, status = 400) => c.json({ error }, status as 400),
  } as never)
  const rewind = () =>
    routes.request('/rewind-open/rewind', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ messageId: 'u2', files: true }),
    })
  const task = (await seed.get('rewind-open'))!
  const at = (more: object) => live.set('rewind-open', { task: { ...task, status: 'running', ...more }, stop: false })
  at({ working: true })
  assert.match(await errorOf(await rewind()), /正在执行/)
  // 自己说完了，派出去的步骤还在改文件
  at({ awaitingUser: true, steps: [{ id: 's', status: 'running' }] })
  assert.match(await errorOf(await rewind()), /正在执行/)
  assert.deepEqual(closed, [])
  at({ awaitingUser: true })
  assert.equal((await rewind()).status, 200)
  assert.deepEqual(closed, ['rewind-open'])
  assert.deepEqual(ids((await seed.get('rewind-open'))!), ['u1', 'a1'])
  assert.equal(readFileSync(path.join(repos.get('rewind-open')!, 'a.txt'), 'utf8'), '一\n')
})

test('这一轮已经结束、执行位还没让出来（在落盘）时撤一个文件：等它收完再撤，不当成正在执行拒掉', async () => {
  const live = new Map()
  const task = (await seed.get('revert-closing'))!
  const done = new Promise<void>((r) => setTimeout(() => (live.delete(task.id), r()), 50))
  live.set(task.id, { task, stop: false, done })
  const routes = revertRoutes({
    store: seed,
    live,
    taskDir: async () => closing,
    bad: (c: Context, error: string, status = 400) => c.json({ error }, status as 400),
  } as never)
  const r = await routes.request(`/${task.id}/revert`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path: 'a.txt' }),
  })
  assert.equal(r.status, 200, await r.clone().text())
  assert.equal(readFileSync(path.join(closing, 'a.txt'), 'utf8'), '一\n')
})
