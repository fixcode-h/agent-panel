/**
 * 「从以前的对话里找」的接口：找一遍（假供应商接口）、记下勾上的、取消、连着失败就停、接着看没看完的。运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, before, beforeEach } from 'node:test'

const dir = mkdtempSync(path.join(tmpdir(), 'panel-history-'))
process.env.AGENT_PANEL_DATA = path.join(dir, 'data')

const { Hono } = await import('hono')
const { setLang } = await import('../../../shared/i18n.ts')
const { Project, ProjectLesson, Settings } = await import('../../../shared/schema.ts')
const { FIND_HEAD } = await import('../../../shared/knowledge/history/heads.ts')
const { saveSettings } = await import('../../settings.ts')
const { listJobs, cancelJob } = await import('../../jobs/registry.ts')
const { projectLessons } = await import('../../lessons.ts')
const { loadProjectLessons, saveProjectLessons } = await import('../../projects/lessons.ts')
const { loadProjectExperience } = await import('../../projects/experience.ts')
const { knowledgeHistoryRoutes } = await import('./routes.ts')
const { forgetTalks } = await import('./store.ts')
type ProjectT = import('../../../shared/schema.ts').Project
type TalkSource = import('../../tasks/talks.ts').TalkSource
type View = import('../../../shared/knowledge/history/types.ts').HistoryView

const sse = (text: string) =>
  [
    { type: 'message_start', message: { usage: { input_tokens: 1000, output_tokens: 1 } } },
    { type: 'content_block_delta', delta: { type: 'text_delta', text } },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 100 } },
  ]
    .map((r) => `data: ${JSON.stringify(r)}\n\n`)
    .join('')
const items = (xs: unknown[]) => sse('```json\n' + JSON.stringify({ items: xs }) + '\n```')

/** 收到的提示词；每条用例换掉 answer */
const asked: string[] = []
let answer: (prompt: string, res: ServerResponse) => void
const server = createServer(async (req, res) => {
  let raw = ''
  for await (const c of req) raw += c
  const prompt = String(JSON.parse(raw).messages.at(-1).content)
  asked.push(prompt)
  answer(prompt, res)
})

const at = (n: number) => new Date(Date.UTC(2026, 10, 1, 8, n)).toISOString()
const word = (id: string, min: number, text: string) => ({ id, role: 'user', at: at(min), text, tools: [] })
const edit = (id: string, min: number, file: string) => ({
  id,
  role: 'agent',
  at: at(min),
  text: '改好了',
  tools: [{ kind: 'edit', label: file }],
})

before(async () => {
  setLang('zh')
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  await saveSettings(
    Settings.parse({
      language: 'zh',
      defaultCli: 'claude',
      experience: { model: 'ds::deepseek-flash' },
      apis: [
        {
          id: 'ds',
          name: '测试供应商',
          protocol: 'anthropic',
          baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
          apiKey: 'sk-xxxx',
          models: ['deepseek-flash'],
        },
      ],
    }),
  )
})
after(async () => {
  server.closeAllConnections()
  await new Promise((ok) => server.close(ok))
  rmSync(dir, { recursive: true, force: true })
})
beforeEach(() => void (asked.length = 0))

type Conv = { id: string; messages: ReturnType<typeof word | typeof edit>[] }
let seq = 0
async function setup(convs: Conv[], lessons: string[] = []) {
  const root = path.join(dir, `proj${++seq}`)
  mkdirSync(path.join(root, '.git'), { recursive: true })
  mkdirSync(path.join(root, 'src'))
  writeFileSync(path.join(root, 'src/a.ts'), '')
  writeFileSync(path.join(root, 'AGENTS.md'), '# 约定\n\n- 函数声明的参数写在一行，不要一个参数一行\n')
  let p: ProjectT = Project.parse({
    id: `p${seq}`,
    name: '项目',
    path: root,
    createdAt: '',
    updatedAt: '',
    knowledgeInRepo: true,
  })
  const agents = { list: async () => [] }
  await saveProjectLessons(
    p,
    [],
    lessons.map((x) => ProjectLesson.parse({ id: x, title: x })),
  )
  const projects = {
    get: async (id: string) => (id === p.id ? p : null),
    list: async () => [p],
    update: async (_id: string, input: import('../../../shared/schema.ts').ProjectInput) => (p = { ...p, ...input }),
  }
  const binned = new Set<string>()
  const talks: TalkSource = {
    list: async () =>
      convs.map((c) => ({
        id: c.id,
        title: `对话 ${c.id}`,
        said: c.messages.filter((m) => m.role === 'user').map((m) => ({ at: m.at, len: m.text.length })),
        busy: false,
      })),
    read: async (id) =>
      binned.has(id)
        ? []
        : [
            {
              id,
              title: `对话 ${id}`,
              messages: convs.find((c) => c.id === id)!.messages as never,
              roots: [root],
            },
          ],
  }
  const app = new Hono()
  knowledgeHistoryRoutes(app, { projects, agents, lessons: projectLessons(projects, { agents }), talks })
  const call = async (method: string, sub = '', body?: unknown) => {
    const r = await app.request(`/projects/${p.id}/knowledge/history${sub}`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    })
    return { status: r.status, body: (await r.json()) as any }
  }
  const view = async (): Promise<View> => (await call('GET')).body
  const settled = async (): Promise<View> => {
    for (let i = 0; i < 400; i++) {
      const v = await view()
      if (!v.running) return v
      await new Promise((ok) => setTimeout(ok, 10))
    }
    throw new Error('没有结束')
  }
  const scan = async (mode = 'more') => {
    const r = await call('POST', '/scan', { mode })
    assert.equal(r.status, 200, JSON.stringify(r.body))
    assert.ok(r.body.running)
    return settled()
  }
  const job = () => listJobs({ projectId: p.id }).at(-1)!
  return { call, view, scan, settled, job, binned, project: () => p }
}

const twoConvs = (): Conv[] => [
  {
    id: 't1',
    messages: [
      word('m1', 0, '函数参数别一个一行，说过几次了'),
      edit('m2', 1, 'src/a.ts'),
      word('m3', 2, '存盘失败要提示我'),
    ],
  },
  {
    id: 't2',
    messages: [word('m4', 10, '存盘失败怎么又没提示'), edit('m5', 11, 'src/a.ts'), word('m6', 12, '入口在 src/a.ts')],
  },
]
/** 按提示词里有哪句话回答：t1 两条、t2 两条，整理时把重复的合起来、写过的认出来 */
const good = (prompt: string, res: ServerResponse) => {
  if (!prompt.startsWith(FIND_HEAD)) {
    const id = (title: string) =>
      /^- ([NE]\d+)｜/m.exec(prompt.split('\n').find((l) => l.includes(`｜${title}`)) ?? '')?.[1]
    const known = /^- (R\d+)｜AGENTS\.md/m.exec(prompt)?.[1]
    return res.end(
      items([
        { id: id('存盘失败必须提示'), same: id('存盘失败要弹提示') },
        { id: id('参数写在一行'), known },
      ]),
    )
  }
  res.end(
    prompt.includes('对话标题：对话 t1')
      ? items([
          { kind: 'rule', words: ['w1'], quote: '函数参数别一个一行', title: '参数写在一行', rule: '声明和定义都是' },
          { kind: 'rule', words: ['w2'], quote: '存盘失败要提示我', title: '存盘失败要弹提示', paths: ['src/a.ts'] },
        ])
      : items([
          { kind: 'rule', words: ['w1'], quote: '', title: '存盘失败必须提示', paths: ['src/a.ts'] },
          {
            kind: 'fact',
            words: ['w2'],
            quote: '入口在 src/a.ts',
            title: '程序入口在 src/a.ts',
            rule: '启动从这里开始',
            paths: ['src/a.ts'],
            expKind: 'locate',
            keywords: ['入口'],
          },
        ]),
  )
}

test('找一遍：合并说过两次的、认出说明文件写着的；勾上的记成教训和经验', async () => {
  const s = await setup(twoConvs())
  const first = await s.view()
  assert.deepEqual([first.left, first.next, first.seen, first.blocked, first.account], [2, 2, 0, '', false])
  assert.equal(first.by, '测试供应商 · deepseek-flash')
  assert.ok(first.estimate.more!.CNY! > 0, JSON.stringify(first.estimate))
  assert.deepEqual([first.estimate.retry, first.estimate.sort], [undefined, undefined])

  answer = good
  const v = await s.scan()
  assert.equal(asked.length, 3)
  assert.deepEqual([v.last?.done, v.last?.total, v.last?.error, v.seen, v.left], [2, 2, undefined, 2, 0])
  assert.ok(Object.values(v.cost)[0]! > 0)
  assert.equal(s.job().status, 'done')
  const by = (title: string) => v.items.find((i) => i.title === title)!
  assert.deepEqual(v.items.map((i) => [i.title, i.kind]).sort(), [
    ['参数写在一行', 'known'],
    ['存盘失败必须提示', 'rule'],
    ['程序入口在 src/a.ts', 'fact'],
  ])
  assert.equal(by('参数写在一行').known?.label, 'AGENTS.md')
  assert.deepEqual(
    by('存盘失败必须提示').quotes.map((q) => [q.task, q.msg, q.text]),
    [
      ['t1', 'm3', '存盘失败要提示我'],
      ['t2', 'm4', '存盘失败怎么又没提示'],
    ],
  )

  const ids = v.items.map((i) => i.id)
  const r = await s.call('POST', '/record', { ids })
  assert.equal(r.status, 200)
  assert.deepEqual([r.body.ok, r.body.failed], [2, []])
  const [l] = (await loadProjectLessons(s.project(), [])).lessons
  assert.deepEqual([l.title, l.source, l.taskId, l.paths], ['存盘失败必须提示', 'user', 't2', ['src/a.ts']])
  // 教训跟着仓库提交：起因只写次数和日期，不写原话
  assert.equal(l.cause, '用户说过 2 次，最近是 2026-11-01')
  const exp = await loadProjectExperience(s.project(), [])
  assert.deepEqual(
    exp.items.map((e) => [e.title, e.source]),
    [['程序入口在 src/a.ts', 'user']],
  )
  // 记过的再点不会记两遍；记下了的不能再改
  assert.equal((await s.call('POST', '/record', { ids })).status, 400)
  const id = r.body.view.items.find((i: { as?: { kind: string } }) => i.as?.kind === 'lesson').id
  assert.equal((await s.call('PATCH', `/items/${id}`, { title: 'x' })).status, 409)
  // 都看过了
  assert.match((await s.call('POST', '/scan', { mode: 'more' })).body.error, /没有还没看过的/)
})

test('改一条：写法改了标上改过，写过的可以还是记，记错了能恢复', async () => {
  const s = await setup(twoConvs())
  answer = good
  const v = await s.scan()
  const known = v.items.find((i) => i.kind === 'known')!
  const patch = async (body: unknown) =>
    ((await s.call('PATCH', `/items/${known.id}`, body)).body as View).items.find((i) => i.id === known.id)!
  let i = await patch({ kind: 'rule' })
  assert.deepEqual([i.kind, i.known, i.edited], ['rule', undefined, undefined])
  i = await patch({ title: '参数一行写完', paths: ['src/'] })
  assert.deepEqual([i.title, i.paths, i.edited], ['参数一行写完', ['src/'], true])
  assert.equal((await patch({ state: 'dropped' })).state, 'dropped')
  assert.equal((await patch({ state: 'new' })).state, 'new')
  assert.equal((await s.call('PATCH', '/items/nope', { state: 'new' })).status, 404)
})

test('还没合并过的先记下、改写、说记错了：之后再合并，都以用户处理过的为准', async () => {
  const s = await setup(twoConvs())
  // 看对话的照答，合并那一步读不懂
  answer = (p, res) => (p.startsWith(FIND_HEAD) ? good(p, res) : res.end(sse('不知道')))
  let v = await s.scan()
  assert.equal(v.items.filter((i) => !i.sorted).length, 4)
  assert.ok(v.estimate.sort!.CNY! > 0)
  const id = (title: string) => v.items.find((i) => i.title === title)!.id
  const ids = [id('存盘失败要弹提示'), id('参数写在一行'), id('程序入口在 src/a.ts')]
  assert.equal((await s.call('POST', '/record', { ids: [ids[0]] })).body.ok, 1)
  await s.call('PATCH', `/items/${ids[1]}`, { title: '参数一行写完' })
  await s.call('PATCH', `/items/${ids[2]}`, { state: 'dropped' })
  answer = good
  v = await s.scan('sort')
  assert.deepEqual(
    ids.map((x) => v.items.find((i) => i.id === x)).map((i) => [i?.title, i?.state, i?.kind, i?.quotes.length]),
    [
      ['存盘失败要弹提示', 'recorded', 'rule', 2],
      ['参数一行写完', 'new', 'rule', 1],
      ['程序入口在 src/a.ts', 'dropped', 'fact', 1],
    ],
  )
  assert.equal(v.items.length, 3)
})

test('没记下的写清原因：教训写不进去、里面像是有密钥；改得不对用中文说清楚', async () => {
  const s = await setup(twoConvs())
  answer = good
  const v = await s.scan()
  const rule = v.items.find((i) => i.kind === 'rule')!
  const patch = (body: unknown) => s.call('PATCH', `/items/${rule.id}`, body)
  // 文件都不在的标出来，换回在的就不标了；只改标题不影响这个标记
  const gone = async (body: unknown) =>
    ((await patch(body)).body as View).items.find((i) => i.id === rule.id)!.gone ?? false
  assert.equal(await gone({ paths: ['src/没有.ts'] }), true)
  assert.equal(await gone({ title: '存盘失败要弹出原因' }), true)
  assert.equal(await gone({ paths: ['src/a.ts'] }), false)
  const long = await patch({ commands: Array(11).fill('x') })
  assert.deepEqual([long.status, long.body.error], [400, '命令最多 10 个'])

  await patch({ rule: `口令是 sk-${'a1B2'.repeat(10)}` }) // secret-check-ok 测试用的假密钥
  let r = await s.call('POST', '/record', { ids: [rule.id] })
  assert.deepEqual([r.body.ok, r.body.failed.length], [0, 1])
  assert.match(r.body.failed[0].why, /密钥/)
  await patch({ rule: '' })
  // 存教训的目录被一个文件占着
  writeFileSync(path.join(s.project().path, 'docs'), '')
  r = await s.call('POST', '/record', { ids: [rule.id] })
  assert.equal(r.body.ok, 0)
  assert.ok(r.body.failed[0].why.length > 5, JSON.stringify(r.body.failed))
  assert.equal(r.body.view.items.find((i: { id: string }) => i.id === rule.id).state, 'new')
})

test('对话删掉了：排着队的不发给模型；找过的连原话一起清掉，别的对话说过的留着', async () => {
  const s = await setup(twoConvs())
  s.binned.add('t2')
  answer = good
  let v = await s.scan()
  assert.ok(asked.every((x) => !x.includes('入口在 src/a.ts')))
  assert.equal(v.seen, 1)
  // 从回收站恢复了还能看
  s.binned.clear()
  v = await s.scan()
  assert.equal(v.items.length, 3)
  await forgetTalks(s.project().id, ['t1'])
  v = await s.view()
  assert.deepEqual(v.items.map((i) => [i.title, i.quotes.map((q) => q.task)]).sort(), [
    ['存盘失败要弹提示', ['t2']],
    ['程序入口在 src/a.ts', ['t2']],
  ])

  // 正等着模型回答时彻底删掉的：回答到了也不把清掉的原话又写回来
  for (const during of ['find', 'sort']) {
    const s = await setup(twoConvs())
    answer = async (p, res) => {
      const mine = during === 'find' ? p.includes('对话标题：对话 t1') : !p.startsWith(FIND_HEAD)
      if (mine) await forgetTalks(s.project().id, ['t1'])
      good(p, res)
    }
    const { items } = await s.scan()
    assert.ok(items.length > 0)
    assert.deepEqual([...new Set(items.flatMap((i) => i.quotes.map((q) => q.task)))], ['t2'], during)
  }
})

test('接口一直报错：连着三个就停，原因写出来；之后能只重看没看成的', async () => {
  const convs = Array.from({ length: 8 }, (_, i) => ({
    id: `c${i}`,
    messages: [word(`w${i}`, i, `第 ${i} 条要求别忘了`)],
  }))
  const s = await setup(convs)
  answer = (_p, res) => res.writeHead(402).end(JSON.stringify({ error: { message: '余额不足' } }))
  let v = await s.scan()
  assert.equal(v.last?.stop, 'failed')
  assert.match(v.last?.error ?? '', /余额不足/)
  assert.ok(asked.length <= 5, `只发了 ${asked.length} 次`)
  assert.equal(v.failed.length, asked.length)
  assert.equal(v.seen, 0)
  assert.deepEqual([s.job().status, s.job().info?.includes('余额不足')], ['failed', true])

  asked.length = 0
  answer = (_p, res) => res.end(items([]))
  const bad = v.failed.length
  v = await s.scan('retry')
  assert.equal(asked.length, bad)
  assert.deepEqual([v.failed.length, v.seen, v.left], [0, bad, 8 - bad])
})

test('回答读不懂只算那一个没看成，别的照常；整理没做成能单独再来一次', async () => {
  const s = await setup(twoConvs())
  answer = (p, res) =>
    p.startsWith(FIND_HEAD) && !p.includes('对话标题：对话 t1') ? good(p, res) : res.end(sse('我看不出来'))
  let v = await s.scan()
  assert.deepEqual([v.last?.done, v.last?.stop], [1, undefined])
  assert.match(v.failed[0].error, /读不懂/)
  assert.match(v.last?.error ?? '', /读不懂/)
  assert.ok(v.items.length === 2 && v.items.every((i) => !i.sorted))
  answer = (_p, res) => res.end(items([]))
  v = await s.scan('sort')
  assert.ok(v.items.every((i) => i.sorted))
  assert.equal(v.last?.error, undefined)
})

test('取消：停下来不再问，看成了的留着；正在找时不能记、不能再点一次', async () => {
  const s = await setup(twoConvs())
  answer = (p, res) => void (p.includes('对话标题：对话 t1') ? good(p, res) : res.write(':等着\n\n'))
  const start = await s.call('POST', '/scan', { mode: 'more' })
  assert.equal(start.status, 200)
  assert.equal((await s.call('POST', '/scan', { mode: 'more' })).status, 400)
  while (!(await s.view()).items.length) await new Promise((ok) => setTimeout(ok, 10))
  assert.equal((await s.call('POST', '/record', { ids: ['x'] })).status, 409)
  await cancelJob(start.body.running)
  const v = await s.settled()
  assert.deepEqual([v.last?.stop, v.last?.error, v.items.length, v.seen, v.left], ['canceled', undefined, 2, 1, 1])
  assert.equal(asked.length, 2)
  assert.equal(s.job().status, 'canceled')
})

test('没填密钥：点之前就写着原因，点了也不会开始', async () => {
  const s = await setup(twoConvs())
  const { getSettings } = await import('../../settings.ts')
  const old = await getSettings()
  await saveSettings({ ...old, experience: { ...old.experience, model: 'gone::x' } })
  try {
    assert.ok((await s.view()).blocked)
    assert.equal((await s.call('POST', '/scan', { mode: 'more' })).status, 400)
    assert.equal((await s.view()).running, undefined)
  } finally {
    await saveSettings(old)
  }
})
