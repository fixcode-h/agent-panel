/**
 * 子对话合回父对话、独立分支还留着的时候撤销：
 * - 合回去的几轮三个撤销接口、撤回都不撤，回同一句话，两边的文件都不动（以前只撤分支里那份，父对话里的还在）；
 * - 合回之后又改出来的照样能撤，只撤到上次合回的样子；
 * - 自己用 git 合回去的，撤的时候认出来；没合过、只是几轮改动互相抵消的不当成合过；合了又在原分支上退掉的照常能撤；
 * - 合回（收下）以后又改的全撤掉：回到收下时的样子，排在后面的马上开始；从没合回过就撤光的不算合回；
 * - 从没收下过就撤光的（撤回到前面连文件一起撤的也算）：父计划接着等、写明在等它重做，父对话继续、收尾都不收它；
 *   记录里混着用户改的、改了又改回去的也认得出；请过的收尾作废；已经让它重做又被打断的照常接着做；
 * - 合回去的那几轮被撤回、重新生成截掉以后，照样只撤到上次合回的样子；撤回时留下的文件还算没收下；
 * - 分支收掉以后在父对话目录里照旧能撤；再继续、分支重建以后，以前的几轮又撤不了。
 * 真仓库 + 真服务端接口，CLI 用 scripts/fake-cli。
 * 运行：npx tsx --test server/tasks/routes/actions/undo-merged.test.ts
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import type { TaskWorktree, TurnChanges } from '../../../../shared/schema.ts'

for (const k of Object.keys(process.env)) if (k.startsWith('GIT_')) delete process.env[k]
const dir = mkdtempSync(path.join(tmpdir(), 'undo-merged-'))
const calls = path.join(dir, 'calls.jsonl')
Object.assign(process.env, {
  AGENT_PANEL_DATA: path.join(dir, 'data'),
  FAKE_CLI_LOG: calls,
  FAKE_NO_OUTPUT_FILE: '1',
  FAKE_TURN_MS: '20',
})

const { createTaskStore } = await import('../../store.ts')
const { tasksApi } = await import('../../index.ts')
const { newTask } = await import('../../../../shared/task.ts')
const { afterWait, waitingAfter } = await import('../../../../shared/children/after.ts')
const { Project, TaskMessage, TaskPlan } = await import('../../../../shared/schema.ts')
const { Settings } = await import('../../../../shared/settings-schema.ts')
const { saveSettings } = await import('../../../settings.ts')
const { setLang } = await import('../../../../shared/i18n.ts')
const { createWorktree } = await import('../../../exec/worktree.ts')
const { beginTurnChanges, endTurnChanges } = await import('../../../turn/changes.ts')
const { wrapWaiting } = await import('../../awaiting.ts')
setLang('zh')
const command = path.resolve(import.meta.dirname, '../../../../scripts/fake-cli/fake-cli.mjs')
await saveSettings(Settings.parse({ language: 'zh', clis: { claude: { enabled: true, command } } }))

const repo = path.join(dir, 'repo')
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
mkdirSync(repo)
git(repo, 'init', '-q', '-b', 'dev')
git(repo, 'config', 'user.name', 't')
git(repo, 'config', 'user.email', 't@t')
const KIDS = ['page', 'asked', 'by-hand', 'same', 'gone', 'undone', 'never', 'singly', 'cut', 'rewound', 'reset']
KIDS.push('flip', 'wrapped', 'broken', 'mine', 'away', 'subrepo')
for (const id of KIDS) writeFileSync(path.join(repo, `${id}.txt`), '0\n')
// 一个子仓库：主仓库只记它停在哪个提交上，里面没提交的看不到
const plug = path.join(repo, 'plug')
mkdirSync(plug)
git(plug, 'init', '-q', '-b', 'main')
git(plug, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'plug')
git(repo, '-c', 'advice.addEmbeddedRepo=false', 'add', '.')
git(repo, 'commit', '-qm', 'init')

const at = '2026-10-01T00:00:00.000Z'
const store = createTaskStore()
const add = (id: string, more: object = {}) =>
  store.create({
    ...newTask({ projectId: 'p', mode: 'chat', prompt: id } as never, undefined, '', id),
    id,
    title: id,
    status: 'done',
    ...more,
  } as never)
await add('parent', { status: 'stopped', stopReason: 'user' })
const step = (id: string, status: string) => ({ id, title: id, status })
const more: Record<string, object> = {
  asked: {
    child: { wrapRequest: { state: 'requested', info: '', at } },
    plans: [{ id: 'p1', title: '', createdAt: at, doneAt: '', steps: [step('s1', 'done'), step('s2', 'pending')] }],
  },
}
const wts: Record<string, TaskWorktree> = {}
for (const id of KIDS) {
  wts[id] = await createWorktree(repo, id, id)
  const changes = [`${id}.txt`, `${id}-1.txt`].map((p) => ({ path: p, add: 1, del: 0 }))
  const baseRef = git(repo, 'rev-parse', 'HEAD')
  await add(id, { parentTaskId: 'parent', worktree: wts[id], baseRef, changes, ...more[id] })
}
// 和父对话共用目录的，和几个排在别人后面的
await add('shared', { parentTaskId: 'parent' })
for (const id of ['again', 'fresh', 'left', 'mixed', 'half'])
  await add(id, { parentTaskId: 'parent', baseRef: git(repo, 'rev-parse', 'HEAD') })
for (const id of ['undone', 'never', 'singly', 'rewound', 'shared', 'again', 'fresh', 'flip', 'mixed', 'wrapped'])
  await add(`next-${id}`, { parentTaskId: 'parent' })
await store.flushAll()
const api = tasksApi({
  agents: { list: async () => [], get: async () => null },
  workflows: { list: async () => [], get: async () => null },
  projectCategories: { list: async () => [], get: async () => null },
  projects: {
    list: async () => [],
    get: async () => Project.parse({ id: 'p', name: '项目', path: repo, createdAt: at, updatedAt: at }),
  },
} as never)
await api.ready()

const get = async (id: string) => (await api.get(id))!
const send = async (method: string, id: string, url: string, body: object = {}) => {
  const headers = { 'content-type': 'application/json' }
  const r = await api.routes.request(`/${id}${url}`, { method, headers, body: JSON.stringify(body) })
  const got = (await r.json()) as { ok?: boolean; error?: string; files?: string[] }
  return { ...got, status: r.status, files: got.files?.sort() }
}
/** 回复上记着的改动 */
const turn = async (id: string, msg: string) => (await get(id)).messages.find((m) => m.id === msg)!.turnChanges!
const post = (id: string, url: string, body?: object) => send('POST', id, url, body)
const merge = async (id: string) => assert.equal((await post(id, '/worktree/merge')).status, 200)
const read = (cwd: string, f: string) =>
  existsSync(path.join(cwd, f)) ? readFileSync(path.join(cwd, f), 'utf8').trim() : null
/** 子对话的一轮：把几个文件写成给的内容，改动照真的那样记到回复上；消息叫 u<n>、a<n>。own 是它自己改的，其余当成用户同时改的 */
async function round(id: string, n: number, files: Record<string, string>, when = at, own = Object.keys(files)) {
  const cwd = wts[id]?.path ?? repo
  let got: TurnChanges | undefined
  const tk = await get(id)
  const keep = { save: (rec: typeof tk.turnTrack) => void (tk.turnTrack = rec) }
  await beginTurnChanges(id, cwd, [], false, keep as never)
  for (const [f, text] of Object.entries(files)) writeFileSync(path.join(cwd, f), `${text}\n`)
  await endTurnChanges(id, (c) => (got = c))
  const tools = own.map((label) => ({ kind: 'edit', label }))
  tk.messages.push(
    TaskMessage.parse({ id: `u${n}`, role: 'user', text: `改 ${n}`, at: when }),
    TaskMessage.parse({ id: `a${n}`, role: 'agent', text: `改好 ${n}`, at: when, tools, turnChanges: got }),
  )
}
/** 页面上的说法靠这两个：分支状态里「撤光了、什么都不剩」，父对话子对话栏那一行的「改动都撤掉了」（git 结果后台补，等它到） */
async function shown(id: string) {
  type Row = Record<string, unknown>
  const list = async (url: string) => (await (await api.routes.request(`/parent/${url}`)).json()) as unknown
  let row: Row = {}
  await until('分支状态补上', async () => {
    row = ((await list('children')) as Row[]).find((x) => x.id === id)!
    return !!row.worktreeChecked
  })
  const { items } = (await list('worktrees')) as { items: Row[] }
  return [items.find((x) => x.taskId === id)!.emptied, row.undone]
}
/** 独立分支列表里：算不算合过、改动是不是都撤掉了 */
async function listed(id: string) {
  const got = await (await api.routes.request('/parent/worktrees')).json()
  const x = (got as { items: { taskId: string; merged: boolean; emptied?: boolean }[] }).items.find(
    (w) => w.taskId === id,
  )!
  return [x.merged, x.emptied]
}
/** 排在它后面的还等着 */
const waiting = async (id: string) => waitingAfter(await get(`next-${id}`))
/** 几个子对话都说完了一轮，父计划里各有一步在等它们，next-<id> 排在后面 */
async function handedOver(...ids: string[]) {
  const now = new Date().toISOString()
  const steps = ids.map((id) => ({
    id,
    title: `等 ${id}`,
    status: 'waiting',
    waits: [{ kind: 'child', ref: id, title: id, at: now, state: 'waiting' }],
  }))
  const plans = [TaskPlan.parse({ id: `p-${ids[0]}`, createdAt: now, steps })]
  assert.equal((await send('PATCH', 'parent', '', { pinned: true })).status, 200)
  Object.assign(await get('parent'), { plans })
  for (const id of ids) {
    Object.assign(await get(id), { status: 'done', stopReason: undefined, turnDoneAt: now })
    if (!(await get(`next-${id}`).catch(() => null))) continue
    const waits = [afterWait([{ id, title: id }], now)]
    Object.assign(await get(`next-${id}`), { status: 'stopped', stopReason: 'after', watch: { waits } })
    assert.equal((await send('PATCH', `next-${id}`, '', { pinned: true })).status, 200)
  }
}
/** 父计划里等它的那一步 */
const parentStep = async (id: string) => {
  const s = (await get('parent')).plans.at(-1)!.steps.find((x) => x.id === id)!
  return [s.status, s.note]
}
const REDO = ['waiting', '还在等它：改动被撤掉了，等它重做']
/** 用户打开父对话页：会给名下每个分支问一次 git */
const openPage = async () => {
  await api.routes.request('/parent/worktrees')
  await new Promise((r) => setTimeout(r, 300))
}
async function until(what: string, ok: () => Promise<boolean>) {
  for (let i = 0; i < 400; i++) {
    if (await ok()) return
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error(`等不到：${what}`)
}
/** 面板会再催它一次「还没合回」、又开一轮：正在执行的等它停下再点，和用户一样 */
async function calm(id: string, url: string, body?: object) {
  let r = await post(id, url, body)
  await until('停下', async () => {
    if (r.error !== '对话正在执行，等这一轮结束后再撤销') return true
    r = await post(id, url, body)
    return false
  })
  return r
}
const SAID = '已经合回父对话，要撤就让父对话去撤'
const refused = (r: { status: number; error?: string }, what: string) =>
  assert.deepEqual([r.status, r.error], [409, SAID], what)

test('页面上合回以后：撤一个文件、一轮、整个对话和撤回都不撤，回同一句话，两边的文件都不动', async () => {
  await round('page', 1, { 'page.txt': '1', 'page-1.txt': '1' })
  await merge('page')
  for (const [url, body] of [
    ['/revert', { path: 'page.txt' }],
    ['/turn-revert', { msg: 'a1' }],
    ['/conv-revert', { scope: 'round' }],
    ['/conv-revert', {}],
    ['/rewind', { messageId: 'u1', files: true }],
  ] as const)
    refused(await post('page', url, body), `${url} ${JSON.stringify(body)}`)
  for (const cwd of [repo, wts.page.path])
    assert.deepEqual([read(cwd, 'page.txt'), read(cwd, 'page-1.txt')], ['1', '1'])
  assert.equal((await get('page')).messages.at(-1)!.id, 'a1', '对话也没有截掉')
})

test('合回之后又改出来的照样能撤：只撤到上次合回的样子，合回去的那一轮不动、也不标成已撤销', async () => {
  const wt = wts.page.path
  await round('page', 2, { 'page.txt': '2', 'page-2.txt': '2' })
  refused(await post('page', '/turn-revert', { msg: 'a1' }), '前一轮还是撤不了')
  refused(await post('page', '/revert', { path: 'page-1.txt' }), '合回以后没再动过的文件')
  const one = await post('page', '/revert', { path: 'page.txt' })
  assert.deepEqual([one.ok, read(wt, 'page.txt')], [true, '1'])
  // 合回去的那一轮不跟着记成撤掉：记了的话它从卡片、右栏上消失，看着像父对话里也没有了
  assert.deepEqual([(await turn('page', 'a1')).undone, (await turn('page', 'a2')).undone], [undefined, ['page.txt']])
  assert.ok((await get('page')).changes.some((x) => x.path === 'page.txt'))
  refused(await post('page', '/revert', { path: 'page.txt' }), '撤到合回时的样子以后')
  const all = await post('page', '/conv-revert')
  assert.deepEqual(
    [all.ok, all.files, read(wt, 'page-2.txt'), read(wt, 'page-1.txt')],
    [true, ['page-2.txt'], null, '1'],
  )
  assert.equal((await turn('page', 'a1')).revertedAt, undefined)
  assert.ok((await turn('page', 'a2')).revertedAt)
  // 撤过的再合一次：不当成合回去的，照旧是「已撤销」
  await merge('page')
  assert.equal((await turn('page', 'a2')).mergedAt, undefined)
  assert.equal((await post('page', '/turn-revert', { msg: 'a2' })).error, '这一轮的改动已经撤销过了')
  // 撤回到合回之后的那句话：连同那一轮改的文件一起撤
  await round('page', 3, { 'page.txt': '3' })
  assert.equal((await post('page', '/rewind', { messageId: 'u3', files: true })).ok, true)
  assert.equal(read(wt, 'page.txt'), '1')
})

test('父对话收下（finish_child）、计划没做完还接着改的：收下的那一轮撤不了，之后改的能撤', async () => {
  await round('asked', 1, { 'asked.txt': '1' })
  git(wts.asked.path, 'commit', '-qam', '改')
  await merge('asked')
  await round('asked', 2, { 'asked.txt': '2' })
  refused(await post('asked', '/turn-revert', { msg: 'a1' }), '收下的那一轮')
  assert.equal((await post('asked', '/conv-revert')).ok, true)
  assert.equal(read(wts.asked.path, 'asked.txt'), '1')
})

test('自己用 git 合回去的，点撤销时才认出来：同样不撤', async () => {
  await round('by-hand', 1, { 'by-hand.txt': '1' })
  git(wts['by-hand'].path, 'commit', '-qam', '改')
  git(repo, 'merge', '-q', '--no-edit', wts['by-hand'].branch)
  refused(await post('by-hand', '/conv-revert'), '整个对话')
  assert.equal(read(wts['by-hand'].path, 'by-hand.txt'), '1')
  assert.ok((await turn('by-hand', 'a1')).mergedAt)
})

test('合回以后用户在原分支上把合并退掉：父对话里没有这几轮了，照常能撤；改动还留在父对话目录里的不算退掉', async () => {
  const before = git(repo, 'rev-parse', 'HEAD')
  await round('reset', 1, { 'reset.txt': '1' })
  await merge('reset')
  git(repo, 'reset', '-q', before)
  refused(await post('reset', '/conv-revert'), '只退了提交，文件还是合过来的样子')
  // 退干净又合了一次：记号照旧在
  git(repo, 'reset', '-q', '--hard', before)
  await merge('reset')
  refused(await post('reset', '/turn-revert', { msg: 'a1' }), '重新合回以后')
  git(repo, 'reset', '-q', '--hard', before)
  await api.routes.request('/reset/worktrees')
  assert.deepEqual([(await turn('reset', 'a1')).mergedAt, (await get('reset')).mergedAt], [undefined, undefined])
  assert.equal((await post('reset', '/conv-revert')).ok, true, '以前一直回「已经合回父对话」，两边都没法撤')
  assert.equal(read(wts.reset.path, 'reset.txt'), '0')
})

test('没合回过、只是两轮改动互相抵消：git 也说「没有要合的」，不当成合回去了，照样能撤', async () => {
  await round('same', 1, { 'same.txt': '1' })
  await round('same', 2, { 'same.txt': '0' })
  const r = await post('same', '/conv-revert', { scope: 'round' })
  assert.deepEqual([r.ok, read(wts.same.path, 'same.txt')], [true, '1'])
})

test('合回以后又改的全撤掉：排在后面的马上开始，不用等它再说一轮；从没合回过就撤光的接着等', async () => {
  // 没重启过的：这一轮说完就是「做完了」，不是起服务时收成的「已中断」
  for (const id of ['undone', 'never', 'singly', 'fresh'])
    Object.assign(await get(id), { status: 'done', stopReason: undefined })
  await round('undone', 1, { 'undone.txt': '1' })
  await merge('undone')
  await round('undone', 2, { 'undone.txt': '2' })
  await round('never', 1, { 'never.txt': '1' })
  await round('singly', 1, { 'singly.txt': '1' })
  await round('shared', 1, { 'shared.txt': '1' })
  await round('fresh', 1, { 'fresh.txt': '1' })
  // 都说完了这一轮；共用目录的一个收下过、又改了一个文件，一个从没收下过
  await handedOver('undone', 'never', 'singly', 'shared', 'fresh')
  Object.assign(await get('shared'), { mergedAt: new Date().toISOString(), child: { unaccepted: 1 } })
  Object.assign(await get('fresh'), { child: { unaccepted: 1 } })
  for (const id of ['undone', 'shared', 'never', 'fresh']) {
    assert.ok(await waiting(id), id)
    assert.equal((await post(id, '/conv-revert')).ok, true, id)
  }
  // 在右栏一个个撤光的，和整个对话一起撤的一样
  assert.equal((await post('singly', '/revert', { path: 'singly.txt' })).ok, true)
  for (const id of ['undone', 'shared']) await until(`next-${id} 开始`, async () => !(await waiting(id)))
  // 打开页面会问一次 git：分支和原分支一样，是撤光了，不是合回去了
  await openPage()
  for (const id of ['never', 'singly', 'fresh']) {
    assert.ok(await waiting(id), id)
    assert.equal((await get(id)).mergedAt, undefined, id)
    // 共用目录的以前标成完成了，父对话会当成交付过往下做
    assert.deepEqual(await parentStep(id), REDO, id)
  }
  assert.equal((await parentStep('shared'))[0], 'done')
})

test('从没合回过，撤回到前面、连文件一起撤：打开页面不当成合回了，后面的接着等；重做、合回以后才放行', async () => {
  await round('rewound', 1, { 'rewound.txt': '1' })
  await handedOver('rewound')
  const r = await post('rewound', '/rewind', { messageId: 'u1', files: true })
  assert.deepEqual([r.ok, read(wts.rewound.path, 'rewound.txt')], [true, '0'])
  await openPage()
  assert.equal((await get('rewound')).mergedAt, undefined, '以前截掉消息就认不出是撤光的，当成合回了')
  assert.ok(await waiting('rewound'))
  assert.deepEqual(await parentStep('rewound'), REDO)
  await round('rewound', 2, { 'rewound.txt': '2' }, new Date().toISOString())
  await merge('rewound')
  await until('next-rewound 开始', async () => !(await waiting('rewound')))
})

test('记录里混着用户改的、改了又改回去的：单独撤掉剩下的那个，照样认得是撤光了', async () => {
  await round('flip', 1, { 'flip.txt': '1' })
  await round('flip', 2, { 'flip.txt': '0', 'flip-1.txt': '1' })
  await round('mixed', 1, { 'mixed.txt': '1', 'notes.txt': '用户写的' }, at, ['mixed.txt'])
  const { files } = await turn('mixed', 'a1')
  Object.assign(await get('mixed'), { child: { unaccepted: 1 }, changes: files })
  await handedOver('flip', 'mixed')
  assert.equal((await post('flip', '/revert', { path: 'flip-1.txt' })).ok, true)
  assert.equal((await post('mixed', '/revert', { path: 'mixed.txt' })).ok, true)
  await openPage()
  for (const id of ['flip', 'mixed']) {
    assert.deepEqual(await parentStep(id), REDO, `${id}：以前看着还剩别的，当成合回、收下了`)
    assert.ok(await waiting(id), id)
    assert.equal((await get(id)).mergedAt, undefined, id)
  }
  assert.equal(read(repo, 'notes.txt'), '用户写的')
})

test('请过收尾以后撤光：收尾请求作废，父对话不再被推着去收；页面上点「合并」说给用户听，照着点「解决」就收得掉', async () => {
  await round('wrapped', 1, { 'wrapped.txt': '1' })
  // 请收尾时面板会先替它提交
  git(wts.wrapped.path, 'commit', '-qam', '改好了')
  await handedOver('wrapped')
  const wrapRequest = { state: 'requested', info: '', at: new Date().toISOString() }
  Object.assign(await get('wrapped'), { child: { wrapRequest } })
  // 结束前钩子和说完以后的提醒都按这个推父对话去收
  const sc = { live: new Map(), merging: new Set(), startQueue: new Set() }
  const list = async () => [await get('wrapped')]
  const pushed = async () => (await wrapWaiting({ ...sc, store: { list } } as never, await get('parent'))).length
  assert.equal(await pushed(), 1)
  assert.equal((await post('wrapped', '/conv-revert')).ok, true)
  assert.equal((await get('wrapped')).child?.wrapRequest, undefined)
  assert.equal(await pushed(), 0, '以前一直推父对话去收，收又一律收不了')
  assert.deepEqual(await parentStep('wrapped'), REDO)
  const merged = await post('wrapped', '/worktree/merge')
  assert.match(merged.error ?? '', /没有要合并的：要重做就发消息告诉它，不做了就去父对话右栏点「解决」/)
  assert.deepEqual([merged.status, (await get('wrapped')).mergedAt], [409, undefined])
  assert.ok(await waiting('wrapped'))
  assert.deepEqual(await shown('wrapped'), [true, true])
  // 分支上只剩互相抵消的提交：以前回「还有没合回的改动，先合并」，和上面那句互相指
  // 两个窗口几乎同时各点一次：后一次等前一次收完，不说「还有没合回的改动」
  const solve = async () => (await send('PATCH', 'wrapped', '', { resolved: true })).status
  // 在等额度恢复的：点「解决」就作废，不然重新打开后什么都没说，面板一重启它就自己接着改
  Object.assign(await get('wrapped'), {
    quotaResume: { input: '', n: 1, tried: [], until: '2099-01-01T00:00:00.000Z' },
  })
  assert.deepEqual(await Promise.all([solve(), new Promise((r) => setTimeout(r, 60)).then(solve)]), [200, 200])
  const now = await get('wrapped')
  assert.deepEqual([now.resolved, !!now.child?.droppedAt, existsSync(now.worktree!.path)], [true, true, false])
  assert.equal(now.worktree!.state, 'discarded', '什么都没合回去，分支列表不能说「已合并」')
  assert.deepEqual([now.quotaResume?.n, now.quotaResume?.until], [1, undefined])
  assert.deepEqual(await listed('wrapped'), [false, true])
  assert.equal(git(repo, 'branch', '--list', now.worktree!.branch), '')
  await until('排在后面的开始', async () => !(await waiting('wrapped')))
  // 它什么都没交：以前父计划那一步打勾、信里写「交付完了」，父对话当成已经做好接着往下做
  await until('父计划收口', async () => (await parentStep('wrapped'))[0] === 'skipped')
  const letters = async () => (await get('parent')).messages.filter((m) => m.text.includes('【子对话状态】「wrapped」'))
  const told = async () => {
    const { text } = (await letters()).at(-1)!
    assert.match(text, /改动都撤掉了，用户点了「解决」不再重做，什么都没有交付/)
    assert.doesNotMatch(text, /交付完了|最近的结果|重试/)
  }
  await told()
  // 页面上点「重新打开」：不再算「什么都没交」；没说话又点了「解决」的照样算
  const reopen = () => send('PATCH', 'wrapped', '', { resolved: false })
  assert.equal((await reopen()).status, 200)
  const open = await get('wrapped')
  assert.deepEqual([open.resolved, open.child?.droppedAt, open.worktree!.state], [false, undefined, 'active'])
  assert.deepEqual(await listed('wrapped'), [false, true], '分支不在了不等于合过')
  assert.equal(await solve(), 200)
  assert.deepEqual([(await get('wrapped')).resolved, !!(await get('wrapped')).child?.droppedAt], [true, true])
  // 重新打开、交代它接着做：分支重建，不改到父对话的目录里
  assert.equal((await reopen()).status, 200)
  assert.equal((await post('wrapped', '/messages', { text: '还是做吧 FAIL' })).status, 200)
  await until('分支重建、说完停下', async () => existsSync(now.worktree!.path) && !(await get('wrapped')).working)
  const again = await get('wrapped')
  assert.deepEqual([existsSync(again.worktree!.path), again.child?.droppedAt], [true, undefined])
  // 父计划还是原来等它的那一步，不一边写着「不再重做」、一边在最后面另补一步
  const waitsFor = (await get('parent')).plans.at(-1)!.steps.filter((s) => s.waits.some((w) => w.ref === 'wrapped'))
  assert.deepEqual(
    waitsFor.map((s) => s.id),
    ['wrapped'],
  )
  // 重做了又撤光：它从头到尾没交过东西，照样等人定，不算合回过；这一轮是失败停下的，点「解决」也不叫父对话去重试
  await round('wrapped', 2, { 'wrapped.txt': '2' }, new Date().toISOString())
  git(again.worktree!.path, 'commit', '-qam', '又改了')
  assert.equal((await calm('wrapped', '/conv-revert')).ok, true)
  assert.deepEqual([(await get('wrapped')).mergedAt, await shown('wrapped')], [undefined, [true, true]])
  assert.equal((await get('wrapped')).status, 'failed')
  // 失败的那一刻父计划已经退回「需要修复」：用户说不做了就不能再催着修
  const steps = async () => (await get('parent')).plans.at(-1)!.steps
  const last = (await steps()).map((s) => s.waits.some((w) => w.ref === 'wrapped')).lastIndexOf(true)
  await until('父计划退回', async () => (await steps())[last].note.startsWith('需要修复'))
  const before = (await letters()).length
  assert.equal(await solve(), 200)
  await until('又告诉父对话一次', async () => (await letters()).length > before)
  await told()
  const at2 = async () => [(await steps())[last].status, (await steps())[last].note]
  await until('父计划又收口', async () => (await at2())[0] === 'skipped')
  // 没点「重新打开」，从菜单「继续」、到点自动继续把它拉起来的：一样先重建分支，不在父对话的目录里跑；父计划接着等它
  writeFileSync(calls, '')
  assert.equal((await post('wrapped', '/resume')).status, 200)
  await until('接着跑完', async () => !!readFileSync(calls, 'utf8') && !(await get('wrapped')).working)
  const ran = JSON.parse(readFileSync(calls, 'utf8').trim().split('\n')[0]) as { cwd: string }
  const kid = await get('wrapped')
  assert.deepEqual([realpathSync(ran.cwd), kid.child?.droppedAt], [realpathSync(kid.worktree!.path), undefined])
  assert.notEqual((await at2())[0], 'skipped')
  // 重做的改动用户自己用 git 合回、又删了分支：都在原分支里，不能因为以前撤光过一次就说成都撤掉了
  await round('wrapped', 3, { 'wrapped.txt': '3' }, new Date().toISOString())
  git(kid.worktree!.path, 'commit', '-qam', '重做好了')
  git(repo, 'merge', '-q', '--no-edit', kid.worktree!.branch)
  git(repo, 'worktree', 'remove', '--force', kid.worktree!.path)
  git(repo, 'branch', '-D', kid.worktree!.branch)
  assert.equal(read(repo, 'wrapped.txt'), '3')
  assert.deepEqual(await listed('wrapped'), [true, undefined])
})

test('撤光以后用户自己又在它的分支里改了：不当成空分支，点「解决」不删，点「合并」照常合回', async () => {
  await round('mine', 1, { 'mine.txt': '1' })
  await handedOver('mine')
  assert.equal((await post('mine', '/conv-revert')).ok, true)
  writeFileSync(path.join(wts.mine.path, 'mine-1.txt'), '我写的\n')
  assert.equal((await send('PATCH', 'mine', '', { resolved: true })).status, 409)
  assert.equal(read(wts.mine.path, 'mine-1.txt'), '我写的')
  assert.deepEqual(await shown('mine'), [undefined, undefined], '说成「改动都撤掉了」，用户会去把分支连自己改的一起删')
  await merge('mine')
  assert.equal(read(repo, 'mine-1.txt'), '我写的')
  assert.ok((await get('mine')).mergedAt)
})

test('撤光以后目录里看不到、却还有东西的：让出分支在别处提交的、子仓库里没提交的，点「解决」都不删', async () => {
  for (const id of ['away', 'subrepo']) {
    await round(id, 1, { [`${id}.txt`]: '1' })
    await handedOver(id)
    git(wts[id].path, 'commit', '-qam', '改好了')
    assert.equal((await post(id, '/conv-revert')).ok, true)
  }
  // 用户把独立目录让出来，在主目录里切到它的分支提交
  const { path: wt, branch } = wts.away
  git(wt, 'checkout', '-q', '-f', '--detach', 'dev')
  git(repo, 'switch', '-q', branch)
  writeFileSync(path.join(repo, 'away-mine.txt'), '我写的\n')
  git(repo, 'add', 'away-mine.txt')
  git(repo, 'commit', '-qm', '我提交的')
  const mine = git(repo, 'rev-parse', 'HEAD')
  git(repo, 'switch', '-q', 'dev')
  assert.equal((await send('PATCH', 'away', '', { resolved: true })).status, 409)
  assert.equal(git(repo, 'rev-parse', branch), mine, '以前连用户的提交一起删了')

  const sub = path.join(wts.subrepo.path, 'plug')
  git(repo, 'clone', '-q', plug, sub)
  writeFileSync(path.join(sub, 'new.txt'), '我写的\n')
  assert.equal((await send('PATCH', 'subrepo', '', { resolved: true })).status, 409)
  assert.equal(read(sub, 'new.txt'), '我写的', '以前整个目录都删了')
})

test('合回以后重新生成，新的一轮又改了同一个文件：单独撤只退到合回时的样子，再合一次父对话里收下的还在', async () => {
  const wt = wts.cut.path
  await round('cut', 1, { 'cut.txt': '1', 'cut-1.txt': '1' })
  await merge('cut')
  assert.equal((await post('cut', '/rewind', { messageId: 'u1' })).ok, true)
  assert.ok(!(await get('cut')).messages.some((m) => m.turnChanges), '记着合回过的那一轮截掉了')
  await round('cut', 2, { 'cut.txt': '2' }, new Date().toISOString())
  assert.equal((await post('cut', '/revert', { path: 'cut.txt' })).ok, true)
  assert.equal(read(wt, 'cut.txt'), '1', '以前退到对话开始时，合回去的也没了')
  refused(await post('cut', '/revert', { path: 'cut-1.txt' }), '合回以后没再动过的')
  await merge('cut')
  assert.deepEqual([read(repo, 'cut.txt'), read(repo, 'cut-1.txt')], ['1', '1'])
})

test('共用目录的撤回到前面、没撤文件：还算没收下、清单里还列着，单独撤得掉，撤光了父计划接着等', async () => {
  await round('left', 1, { 'left.txt': '1' })
  const changes = ['left.txt', 'left-1.txt'].map((p) => ({ path: p, add: 1, del: 0 }))
  Object.assign(await get('left'), { child: { unaccepted: 1 }, changes })
  await handedOver('left')
  assert.equal((await post('left', '/rewind', { messageId: 'u1' })).ok, true)
  assert.equal((await get('left')).child?.unaccepted, 1)
  await round('left', 2, { 'left-1.txt': '2' }, new Date().toISOString())
  assert.equal((await post('left', '/revert', { path: 'left-1.txt' })).ok, true)
  assert.deepEqual(
    [(await get('left')).changes.map((c) => c.path), (await get('left')).child?.unaccepted],
    [['left.txt'], 1],
  )
  assert.equal((await post('left', '/revert', { path: 'left.txt' })).ok, true)
  assert.deepEqual([read(repo, 'left.txt'), (await get('left')).child?.unaccepted], [null, undefined])
  assert.deepEqual(await parentStep('left'), REDO)
})

test('分支收掉以后撤的就是父对话目录里那份，照旧能撤；再继续、分支重建以后，以前的几轮又撤不了', async () => {
  await round('gone', 1, { 'gone.txt': '1' })
  await round('gone', 2, { 'gone-1.txt': '1' })
  await merge('gone')
  assert.equal((await send('PATCH', 'gone', '', { resolved: true })).status, 200)
  assert.equal((await get('gone')).worktree!.state, 'merged')
  assert.equal((await post('gone', '/turn-revert', { msg: 'a2' })).ok, true)
  assert.deepEqual([read(repo, 'gone.txt'), read(repo, 'gone-1.txt')], ['1', null])
  git(repo, 'add', '.')
  git(repo, 'commit', '-qm', '撤掉一轮')
  // 以前合回、收掉的没有记过合回时间：分支重建时补上
  delete (await turn('gone', 'a1')).mergedAt
  // 这一轮又改了文件：分支上有没合回的，说完不会又被收掉
  const edits = path.join(dir, 'edits.json')
  writeFileSync(edits, JSON.stringify({ steps: [{ file: 'gone-2.txt', text: '2' }] }))
  await post('gone', '/messages', { text: `接着做 EDITS(${edits})` })
  await until('这一轮说完', async () => (await get('gone')).messages.filter((m) => m.turnChanges).length === 3)
  refused(await calm('gone', '/turn-revert', { msg: 'a1' }), '重建以后')
  assert.equal((await calm('gone', '/turn-revert', { msg: 'a2' })).error, '这一轮的改动已经撤销过了')
  assert.deepEqual((await calm('gone', '/conv-revert')).files, ['gone-2.txt'], '新改的照样能撤')
})

test('父对话继续时：撤光的子对话不收口、不删分支，排在后面的接着等，续接说明里说清是用户撤掉的', async () => {
  for (const id of ['broken', 'half']) await round(id, 1, { [`${id}.txt`]: '1' })
  Object.assign(await get('half'), { child: { unaccepted: 1 } })
  await handedOver('never', 'fresh', 'broken', 'half')
  for (const id of ['broken', 'half']) {
    assert.equal((await post(id, '/conv-revert')).ok, true)
    assert.deepEqual(await parentStep(id), REDO)
    await new Promise((r) => setTimeout(r, 5))
    const now = new Date().toISOString()
    ;(await get(id)).messages.push(TaskMessage.parse({ id: 'u2', role: 'user', text: '换个办法重做', at: now }))
    Object.assign(await get(id), { status: 'stopped', stopReason: 'parent' })
    assert.equal((await send('PATCH', id, '', { pinned: true })).status, 200)
  }
  Object.assign(await get('parent'), { status: 'stopped', stopReason: 'user' })
  ;(await get('parent')).messages.push(TaskMessage.parse({ id: 'pu', role: 'user', text: '接着做', at }))
  assert.equal((await post('parent', '/resume')).status, 200)
  await until('父对话说完', async () => (await get('parent')).messages.at(-1)!.role === 'agent')
  const kid = await get('never')
  assert.deepEqual([kid.resolved ?? false, kid.worktree!.state], [false, 'active'])
  for (const id of ['never', 'fresh']) assert.ok(await waiting(id), id)
  const told = readFileSync(calls, 'utf8')
  assert.match(told, /改动被用户撤掉了的子对话：[^\n]*「never」[^\n]*要不要重做由你和用户定/)
  assert.match(told, /改动被用户撤掉了的子对话：[^\n]*「fresh」/)
  assert.doesNotMatch(told, /已经合回的子对话：[^\n。]*「never」/)
  assert.match(told, /一起中断的子对话已经由面板拉起来接着做：[^。]*「broken」[^。]*「half」/)
  assert.doesNotMatch(told, /改动被用户撤掉了的子对话：[^\n。]*「(broken|half)」/)
})

test('共用目录的子对话收下以后又改了两个文件：单独撤掉一个还不放行，两个都撤掉才变回已完成、排在后面的开始', async () => {
  await round('again', 1, { 'again.txt': '1' })
  const now = new Date().toISOString()
  Object.assign(await get('again'), { status: 'done', stopReason: undefined, mergedAt: now, turnDoneAt: now })
  await new Promise((r) => setTimeout(r, 5))
  await round('again', 2, { 'again.txt': '2', 'again-1.txt': '2' }, new Date().toISOString())
  const changes = ['again.txt', 'again-1.txt'].map((p) => ({ path: p, add: 1, del: 0 }))
  Object.assign(await get('again'), { child: { unaccepted: 2 }, changes })
  const waits = [afterWait([{ id: 'again', title: 'again' }], now)]
  Object.assign(await get('next-again'), { status: 'stopped', stopReason: 'after', watch: { waits } })
  assert.equal((await send('PATCH', 'next-again', '', { pinned: true })).status, 200)

  assert.equal((await post('again', '/revert', { path: 'again-1.txt' })).ok, true)
  assert.equal((await get('again')).child?.unaccepted, 1)
  assert.ok(await waiting('again'))
  // 收下之前也改过的：撤完是对话开始时的样子，和收下那一刻不一样，照样是撤掉了
  assert.equal((await post('again', '/revert', { path: 'again.txt' })).ok, true)
  assert.equal((await get('again')).child?.unaccepted, undefined)
  await until('next-again 开始', async () => !(await waiting('again')))
})
