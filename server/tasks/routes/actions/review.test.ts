/** 「审查改动」审什么、从哪里比起（planReview、review-base.ts）：真仓库上跑。运行：npx tsx --test server/tasks/routes/actions/review.test.ts */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
// 工具包先把数据目录指到临时目录、固定中文，再加载别的模块
import { git, project } from '../../../exec/worktree-test-kit.ts'
import type { Agent, TaskMessage } from '../../../../shared/schema.ts'
import type { HookFacts } from '../../../../shared/hooks/index.ts'

const { Settings, Task } = await import('../../../../shared/schema.ts')
const { compareBase, reviewFrom } = await import('../../../exec/review-base.ts')
const { planReview, reviewAgain } = await import('./review.ts')
const { panelSlash } = await import('../../../exec/review-slash.ts')
const { turnFilesHook } = await import('../../../hooks/turn-files.ts')
const { beginKeptTurn, endKeptTurn } = await import('../../../turn/keep/turn.ts')
const { undoSpans } = await import('../../../turn/spans.ts')
const { dropKept } = await import('../../../turn/keep/store.ts')
const { saveSettings } = await import('../../../settings.ts')
// 读设置时会按里面的语言换文案（留底那几个模块也会带进设置）：断言的是中文
await saveSettings(Settings.parse({ language: 'zh' }))

const boss = { id: 'boss', name: '协调', canDelegate: true } as Agent
const reviewer = { id: 'r', name: '评审', origin: 'builtin:reviewer', enabled: true, cli: 'claude' } as Agent
const agents = [{ ...boss, cli: 'claude' } as Agent, reviewer]
const task = (over: Record<string, unknown> = {}) =>
  Task.parse({
    id: 't',
    title: 't',
    projectId: 'p',
    mode: 'agent',
    agentId: 'boss',
    status: 'done',
    createdAt: '',
    updatedAt: '',
    ...over,
  })
const changed = { changes: [{ path: 'a.ts', add: 1, del: 0 }] }
const head = (dir: string) => git(dir, 'rev-parse', 'HEAD').toString().trim()
const put = (dir: string, file: string) => writeFileSync(path.join(dir, file), `${file}\n`)
const commit = (dir: string, file: string) => {
  put(dir, file)
  git(dir, 'add', '-A')
  git(dir, 'commit', '-qm', file)
  return head(dir)
}

test('派评审：看对话自己的改动，没有就看还没提交的，都没有当场说', async () => {
  const dir = project()
  const plan = (over = {}, branch = '') => planReview(dir, task(over), [boss], 'subtask', branch)
  assert.match(((await plan()) as { error: string }).error, /没有可审查的改动.*\/review 分支名/)
  const own = (await plan(changed)) as { text: string; prompt: string }
  assert.equal(own.text, '审查这个对话改过的文件')
  assert.match(own.prompt, /## 用户要审查改动/)
  put(dir, 'draft.ts')
  const open = (await plan()) as { text: string; prompt: string }
  assert.equal(open.text, '审查还没提交的改动')
  assert.match(open.prompt, /base 写 "HEAD"/)
  git(dir, 'branch', 'side')
  assert.match(((await plan({}, 'side')) as { prompt: string }).prompt, /base 写 "side"/)
  assert.deepEqual(await plan(changed, 'nope'), { error: '找不到分支「nope」' })
  // 后面写的是一句要求，不是分支名：照原话交给评审，不说找不到分支
  const said = (await plan(changed, '只看登录页')) as { text: string; prompt: string }
  assert.equal(said.text, '/review 只看登录页')
  assert.match(said.prompt, /照用户写的「只看登录页」/)
  git(dir, 'branch', '登录改版')
  assert.match(
    ((await plan(changed, '登录改版')) as { prompt: string }).prompt,
    /base 写 "登录改版"/,
    '中文分支名照样认',
  )
})

test('不是 git 的项目：对话自己改过文件照样能派评审，和分支比就说清楚做不到', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ap-review-ask-'))
  const plan = (over = {}, branch = '') => planReview(dir, task(over), [boss], 'subtask', branch)
  assert.ok('prompt' in (await plan(changed)))
  assert.match(((await plan(changed, 'dev')) as { error: string }).error, /不是 git 仓库，没法和分支比/)
  assert.match(((await plan()) as { error: string }).error, /进那个子对话里点「审查改动」/)
})

test('不是 git 的项目：只用 sed 改过代码、清单是空的，照样审得了，不说「没改过文件」', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ap-review-sed-'))
  put(dir, 'a.lua')
  await beginKeptTurn('t', dir, false)
  const hook = turnFilesHook({ taskId: 't', cwd: dir, commands: true })
  const facts = {
    tool: { kind: 'shell', name: 'Bash', id: 'c1', input: { command: `sed -i 's/a/b/' a.lua` }, path: '', paths: [] },
  } as unknown as HookFacts
  await hook.before(facts)
  writeFileSync(path.join(dir, 'a.lua'), 'b.lua\n')
  await hook.after(facts)
  const got = (await planReview(dir, task(), [boss], 'subtask')) as { text: string }
  assert.equal(got.text, '审查这个对话改过的文件')
  // 从别处当普通消息发来的 /review：范围和按钮一样，不说成「还没提交的」（不是 git 没有这回事）
  let turnChanges: TaskMessage['turnChanges']
  await endKeptTurn('t', (c) => (turnChanges = c))
  const messages = [{ id: 'm', role: 'agent', text: '', at: '', turnChanges }]
  const ctx = { task: task({ messages }), agents, settings: Settings.parse({}) }
  assert.match(panelSlash(ctx, { coordinator: false } as never)('review', '')!, /这个对话改过的文件/)
})

test('不是 git 的项目：改过的都撤回去了就说没有可审的，不白派一次；撤了又改的、留底清掉的照样审', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ap-review-undone-'))
  put(dir, 'a.lua')
  await beginKeptTurn('u', dir, false)
  const hook = turnFilesHook({ taskId: 'u', cwd: dir, commands: true })
  const file = path.join(dir, 'a.lua')
  const edit = async (text: string) => {
    const facts = {
      tool: { kind: 'edit', name: 'Edit', id: text, input: { file_path: file }, path: file, paths: [file] },
    } as unknown as HookFacts
    await hook.before(facts)
    writeFileSync(file, text)
    await hook.after(facts)
  }
  await edit('b\n')
  // 撤销以后改文件的那次工具调用还留在消息里
  const turn = (revertedAt?: string) => ({
    id: 'm',
    role: 'agent',
    at: '',
    tools: [{ id: 'x', name: 'Edit', kind: 'edit', label: 'a.lua' }],
    turnChanges: { spans: [], files: [{ path: 'a.lua', add: 1, del: 1 }], revertedAt },
  })
  const plan = (id: string, revertedAt?: string) =>
    planReview(dir, task({ id, messages: [turn(revertedAt)] }), [boss], 'subtask')
  assert.ok('prompt' in (await plan('u')))
  put(dir, 'a.lua')
  assert.match(((await plan('u', 'now')) as { error: string }).error, /没有可审查的改动/)
  assert.match(((await plan('u')) as { error: string }).error, /改的都撤回去了/, '一个一个撤的，那一轮没标成已撤销')
  await edit('c\n')
  assert.ok('prompt' in (await plan('u', 'now')))
  assert.ok('prompt' in (await plan('没留底')), '没有留底可看的照消息里记的算')
  // 归档过、留底清掉了，再打开又聊了一轮：留底是空的，不能说它没改过
  await dropKept('u')
  await beginKeptTurn('u', dir, false)
  assert.ok('prompt' in (await plan('u')))
})

/** 没有版本管理的目录里的一个对话：一轮里用编辑工具、命令改 a.txt，改动照真实流程记到消息上 */
function keptConv(id: string, dir: string) {
  const file = path.join(dir, 'a.txt')
  const hook = turnFilesHook({ taskId: id, cwd: dir, commands: true })
  const messages: TaskMessage[] = []
  const say = (over: object) =>
    messages.push({ id: `${id}${messages.length}`, role: 'agent', at: '', text: '', tools: [], ...over } as never)
  const run = async (tool: object, work: () => void) => {
    const facts = {
      tool: { id: `${id}${messages.length}`, input: {}, path: '', paths: [], ...tool },
    } as unknown as HookFacts
    await hook.before(facts)
    work()
    await hook.after(facts)
  }
  /** 把第 n 行写成 text（编辑工具） */
  const edit = async (n: number, text: string) => {
    say({ tools: [{ id: 'x', name: 'Edit', kind: 'edit', label: 'a.txt' }] })
    await run({ kind: 'edit', name: 'Edit', path: file, paths: [file] }, () => setLine(file, n, text))
  }
  const sed = (n: number, text: string) =>
    run({ kind: 'shell', name: 'Bash', input: { command: `sed -i '${n}s/.*/${text}/' a.txt` } }, () =>
      setLine(file, n, text),
    )
  return {
    ...{ messages, edit, sed },
    /** 用户在编辑器里改，面板看不到 */
    byHand: (n: number, text: string) => setLine(file, n, text),
    turn: async (...work: (() => Promise<void>)[]) => {
      say({ role: 'user' })
      await beginKeptTurn(id, dir, false)
      for (const w of work) await w()
      await endKeptTurn(id, (turnChanges) => say({ turnChanges }))
    },
    /** 用面板撤掉最后 n 轮 */
    undo: async (n: number) => {
      const spans = messages.flatMap((m) => m.turnChanges?.spans ?? []).slice(-n)
      assert.equal((await undoSpans(dir, spans, ['a.txt'])).ok, true)
    },
    plan: async () => {
      const r = await planReview(dir, task({ id, messages }), [boss], 'subtask')
      return 'error' in r ? r.error : '派评审'
    },
  }
}
const setLine = (file: string, n: number, text: string) => {
  const lines = readFileSync(file, 'utf8').split('\n')
  lines[n - 1] = text
  writeFileSync(file, lines.join('\n'))
}

test('不是 git 的项目：这个对话改的已经撤掉、别的对话又改过同一个文件，照实说没有可审的；还剩一部分的照样审', async () => {
  type Conv = ReturnType<typeof keptConv>
  const some = async (me: Conv) => {
    await me.turn(() => me.edit(1, 'A'))
    await me.turn(() => me.sed(5, 'B'))
    await me.undo(1)
  }
  const cases: Record<string, (me: Conv) => Promise<void>> = {
    用面板撤的: async (me) => {
      await some(me)
      await me.undo(2)
    },
    用命令改回去的: async (me) => {
      await me.turn(() => me.edit(1, 'A'))
      await me.turn(() => me.sed(1, '1'))
    },
    同一轮里改了又改回去的: (me) =>
      me.turn(
        () => me.edit(1, 'A'),
        () => me.edit(1, '1'),
      ),
    用户在编辑器里改回去的: async (me) => {
      await me.turn(() => me.edit(1, 'A'))
      me.byHand(1, '1')
    },
    只撤了后一轮: some,
    撤完又改了: async (me) => {
      await some(me)
      await me.undo(2)
      await me.turn(() => me.edit(1, 'C'))
    },
  }
  const got: Record<string, string> = {}
  for (const [name, work] of Object.entries(cases)) {
    const dir = mkdtempSync(path.join(tmpdir(), 'ap-review-gone-'))
    writeFileSync(path.join(dir, 'a.txt'), '1\n2\n3\n4\n5\n6\n7\n8\n9\n')
    const n = Object.keys(got).length
    const [me, other] = [keptConv(`me${n}`, dir), keptConv(`other${n}`, dir)]
    await work(me)
    await other.turn(() => other.edit(9, 'other'))
    got[name] = (await me.plan()).replace(/^没有可审查的改动.*改的都撤回去了.*/, '没有可审的')
  }
  assert.deepEqual(got, {
    用面板撤的: '没有可审的',
    用命令改回去的: '没有可审的',
    同一轮里改了又改回去的: '没有可审的',
    用户在编辑器里改回去的: '没有可审的',
    只撤了后一轮: '派评审',
    撤完又改了: '派评审',
  })
})

test('直接用 CLI 和全能对话：照旧走 CLI 的审查、开评审子对话', async () => {
  const dir = project()
  assert.match(((await planReview(dir, task(), [], 'cli')) as { error: string }).error, /没有还没提交的/, '不白跑一轮')
  put(dir, 'draft.ts')
  assert.deepEqual(await planReview(dir, task(), [], 'cli'), {
    text: '审查还没提交的改动',
    op: { kind: 'review', target: { type: 'uncommitted' } },
  })
  git(dir, 'branch', 'side')
  assert.deepEqual(await planReview(dir, task(), [], 'cli', 'side'), {
    text: '审查相对 side 的改动',
    op: { kind: 'review', target: { type: 'base', branch: 'side' } },
  })
  const said = (await planReview(dir, task(), [], 'cli', '重点看 并发')) as { op: { target: { type: string } } }
  assert.equal(said.op.target.type, 'custom')
  assert.deepEqual(await planReview('', task(), [], 'cli'), { error: '项目不是 git 仓库，没法审查改动' })
  assert.deepEqual(
    await planReview('', task(), [], 'cli', '看看上面那段 SQL 有没有问题'),
    { text: '/review 看看上面那段 SQL 有没有问题' },
    'Chat 页写了要审什么的照写的审，不拿「不是 git」拦',
  )
  assert.deepEqual(await planReview(dir, task(), [], 'child', 'side'), { text: '/review side' })
})

test('和分支比：从分叉点比起，对方后来的提交不算；子对话的评审不能比它自己的改动看得少', async (t) => {
  const dir = project()
  const start = head(dir)
  const up = `${dir}-up`
  git(dir, 'worktree', 'add', '-q', '-b', 'up', up)
  t.after(() => git(dir, 'worktree', 'remove', '--force', up))
  commit(up, 'theirs.ts')
  const mine = commit(dir, 'mine.ts')
  assert.equal(await compareBase(dir, 'up'), start)
  assert.equal(await compareBase(dir, 'HEAD'), mine)
  assert.equal(await compareBase(dir, 'nope'), '')
  assert.equal(await compareBase(dir, '--all'), '', '横杠开头的不交给 git')
  assert.equal(await reviewFrom(dir, 'HEAD'), mine, '主对话照写的比')
  assert.equal(await reviewFrom(dir, 'HEAD', start), start, '子对话提交过的也要看到')
  assert.equal(await reviewFrom(dir, 'up', mine), start, '写的范围更大就用写的')
  assert.equal(await reviewFrom(dir, 'nope', start), '', '认不出的不悄悄换成别的范围')
})

test('改完已经合回去、独立分支的目录回收了：点名从它开始时的提交比，不然重建出来的分支上「没有改动」', async () => {
  const dir = project()
  const start = head(dir)
  commit(dir, 'a.ts')
  commit(dir, 'others.ts')
  const over = (baseRef: string, state = 'merged') => ({
    ...changed,
    baseRef,
    worktree: { path: `${dir}-gone`, branch: 'x', baseBranch: 'master', state },
  })
  const plan = (o: object, arg = '') => planReview(dir, task(o as Record<string, unknown>), [boss], 'subtask', arg)
  const got = (await plan(over(start))) as { text: string; prompt: string }
  assert.equal(got.text, '审查这个对话改过的文件')
  assert.ok(got.prompt.includes(`base 写 "${start}"、files 写 ["a.ts"]`), got.prompt)
  assert.ok(((await plan(over(start), '重点看 并发')) as { prompt: string }).prompt.includes(`base 写 "${start}"`))
  assert.match(((await plan(over('0'.repeat(40)))) as { error: string }).error, /找不到它开始时的提交/)
  assert.match(((await plan(over(start, 'discarded'))) as { prompt: string }).prompt, /不写 base/)
})

test('没交到 CLI 就出错、点重试：照对话里那句短的重新展开成完整的要求，和重新点一次一样', async () => {
  const dir = project()
  put(dir, 'draft.ts')
  git(dir, 'branch', 'side')
  const tk = task(changed)
  const scope = { taskDir: async () => dir, store: { get: async () => undefined } } as never
  const again = (text: string, over = {}, all = agents) => reviewAgain(scope, task({ ...changed, ...over }), all, text)
  for (const arg of ['', 'side', '只看登录页']) {
    const first = (await planReview(dir, tk, agents, 'subtask', arg)) as { text: string; prompt: string }
    assert.deepEqual(await again(first.text), { prompt: first.prompt, op: undefined }, first.text)
  }
  // 直接用 CLI 的：照样让 CLI 自己审一轮，不是把那句短的当普通消息发
  const cli = await again('审查相对 side 的改动', { agentId: '' }, [])
  assert.deepEqual(cli?.op, { kind: 'review', target: { type: 'base', branch: 'side' } })
  // 分支没了：不挡重试，原因一起交过去；不是要求审查的不管
  git(dir, 'branch', '-D', 'side')
  assert.match((await again('审查相对 side 的改动'))!.prompt, /^审查相对 side 的改动\n.*找不到分支「side」/)
  assert.equal(await again('把登录页改成中文'), undefined)
})
