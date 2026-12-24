import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

// 迁移在临时数据目录里跑，别碰本机的
const root = mkdtempSync(path.join(tmpdir(), 'agent-panel-migrations-'))
process.env.AGENT_PANEL_DATA = path.join(root, 'default')

const { runMigrations, readDataVersion, DATA_VERSION, MIGRATIONS, MIN_DATA_VERSION } = await import('./index.ts')
const { listSnapshots, pickSnapshot, unpackSnapshot } = await import('../backup/snapshot.ts')
const { parseMessagesJsonl } = await import('../tasks/messages-file.ts')

let n = 0
const freshDir = () => {
  const d = path.join(root, `d${n++}`)
  mkdirSync(d, { recursive: true })
  return d
}
/** 已经有数据的目录（有设置文件）：不会被当成新装，按版本号跑迁移 */
const usedDir = (version?: number) => {
  const d = freshDir()
  writeFileSync(path.join(d, 'settings.json'), '{}')
  if (version !== undefined) writeFileSync(path.join(d, 'data-version.json'), JSON.stringify({ version, history: [] }))
  return d
}
const write = (file: string, data: unknown) => {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data), 'utf8')
}
const json = (file: string) => JSON.parse(readFileSync(file, 'utf8'))
const quiet = () => {}

const task = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  projectId: '',
  title: id,
  mode: 'chat',
  status: 'done',
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z',
  ...extra,
})
const message = (id: string, role: 'user' | 'agent', text: string) => ({ id, role, text, tools: [], at: '' })

test('新装的空目录：什么都不改，版本号直接记到最新', async () => {
  const d = freshDir()
  const res = await runMigrations({ dataDir: d, log: quiet })
  assert.equal(res.from, 0)
  assert.equal(res.to, DATA_VERSION)
  assert.equal((await readDataVersion(d)).version, DATA_VERSION)
  assert.ok(!existsSync(path.join(d, 'tasks')), '没建出多余的目录')
})

test('版本号：跑过的不再跑；导入备份后从升级起点重跑结果不变', async () => {
  const d = usedDir(MIN_DATA_VERSION)
  const dir = path.join(d, 'tasks', 'chats')
  write(path.join(dir, 'x.json'), task('x', { waitAfter: [] }))
  write(path.join(dir, 'x.messages.jsonl'), JSON.stringify(message('u', 'user', '一')) + '\n')
  const first = await runMigrations({ dataDir: d, log: quiet })
  assert.equal(first.ran.length, MIGRATIONS.length)
  const again = await runMigrations({ dataDir: d, log: quiet })
  assert.deepEqual(again.ran, [], '已经是最新版本')
  const meta = readFileSync(path.join(dir, 'x.json'), 'utf8')
  const redo = await runMigrations({ dataDir: d, from: MIN_DATA_VERSION, log: quiet })
  assert.equal(redo.ran.length, MIGRATIONS.length)
  assert.equal(readFileSync(path.join(dir, 'x.json'), 'utf8'), meta, '幂等')
})

test('升级起点以前的数据：拒绝启动；没有版本文件但有数据的（更早的安装）也一样', async () => {
  assert.equal((await runMigrations({ dataDir: usedDir(MIN_DATA_VERSION - 1), log: quiet })).tooOld, true)
  assert.equal((await runMigrations({ dataDir: usedDir(), log: quiet })).tooOld, true)
})

test('迁移失败：停在失败之前的版本，后面的不跑，下次启动再试', async () => {
  const d = usedDir()
  const ran: number[] = []
  const list = [1, 2, 3].map((version) => ({
    version,
    name: `m${version}`,
    async run() {
      if (version === 2) throw new Error('文件被占用')
      ran.push(version)
    },
  }))
  const res = await runMigrations({ dataDir: d, migrations: list, log: quiet })
  assert.deepEqual(ran, [1])
  assert.equal(res.failed?.version, 2)
  assert.equal((await readDataVersion(d)).version, 1)
})

test('数据是更新版本写的：一个文件都不动；太老的版本接不上：告诉调用方拒绝启动', async () => {
  const d = freshDir()
  write(path.join(d, 'data-version.json'), { version: 999, history: [] })
  write(path.join(d, 'tasks', 'chats', 'x.messages.json'), [message('u', 'user', '一')])
  const res = await runMigrations({ dataDir: d, log: quiet })
  assert.equal(res.newer, true)
  assert.ok(existsSync(path.join(d, 'tasks', 'chats', 'x.messages.json')), '没转换')
  const old = usedDir()
  const list = [5, 6].map((version) => ({ version, name: `m${version}`, async run() {} }))
  assert.equal((await runMigrations({ dataDir: old, migrations: list, log: quiet })).tooOld, true)
})

test('整份备份管不到的文件逐个留，只留最近 3 个版本的', async () => {
  const d = usedDir()
  const list = [1, 2, 3, 4, 5].map((version) => ({
    version,
    name: `m${version}`,
    async run(ctx: { dataDir: string; backup: (f: string) => Promise<void> }) {
      const f = path.join(ctx.dataDir, 'f.txt')
      write(f, String(version))
      await ctx.backup(f)
    },
  }))
  await runMigrations({ dataDir: d, migrations: list, log: quiet })
  const perFile = readdirSync(path.join(d, 'backup')).filter((n) => /^\d{4}-/.test(n))
  assert.deepEqual(perFile.sort(), ['0003-m3', '0004-m4', '0005-m5'])
})

/** 只改一个文件的迁移 */
const touch = (version: number, fail?: () => boolean) => ({
  version,
  name: `m${version}`,
  async run(ctx: { dataDir: string; backup: (f: string) => Promise<void> }) {
    const f = path.join(ctx.dataDir, 'settings.json')
    await ctx.backup(f)
    write(f, { v: version })
    if (fail?.()) throw new Error('文件被占用')
  },
})
const wholeBackups = (d: string) =>
  readdirSync(path.join(d, 'backup'))
    .filter((n) => n.startsWith('data-v'))
    .sort()

test('升级数据之前整份留一份：在范围里的文件不再逐个留第二遍；附件这类大件不进备份', async () => {
  const d = usedDir(1)
  write(path.join(d, 'tasks', 'chats', 'a.json'), task('a'))
  write(path.join(d, 'tasks', 'files', 'big.bin'), 'x')
  await runMigrations({ dataDir: d, migrations: [touch(1), touch(2)], log: quiet })
  assert.equal(wholeBackups(d).length, 1)
  assert.ok(!existsSync(path.join(d, 'backup', '0002-m2')), '整份备份里已经有了')
  const [s] = await listSnapshots(d)
  assert.deepEqual([s.dataVersion, s.done, s.files], [1, true, 2])
  const to = freshDir()
  await unpackSnapshot(s, to)
  assert.deepEqual(json(path.join(to, 'settings.json')), {})
  assert.equal(json(path.join(to, 'tasks', 'chats', 'a.json')).id, 'a')
  assert.ok(!existsSync(path.join(to, 'tasks', 'files')))
  await runMigrations({ dataDir: d, migrations: [touch(1), touch(2)], log: quiet })
  assert.equal(wholeBackups(d).length, 1, '不升数据版本的启动不留')
})

test('升级到一半失败、下次接着升：沿用第一次的备份，不拿改了一半的数据再留一份', async () => {
  const d = usedDir(1)
  let broken = true
  const list = [touch(1), touch(2), touch(3, () => broken)]
  assert.equal((await runMigrations({ dataDir: d, migrations: list, log: quiet })).failed?.version, 3)
  assert.equal((await readDataVersion(d)).version, 2)
  broken = false
  assert.equal((await runMigrations({ dataDir: d, migrations: list, log: quiet })).to, 3)
  const all = await listSnapshots(d)
  assert.deepEqual(
    all.map((s) => [s.dataVersion, s.done]),
    [[1, true]],
  )
  const to = freshDir()
  await unpackSnapshot(all[0], to)
  assert.deepEqual(json(path.join(to, 'settings.json')), {}, '是升级之前的样子')
})

test('整份备份只留最近 5 份；挑给旧程序用的是它读得懂的里面最近的一份', async () => {
  const d = usedDir(1)
  for (let v = 2; v <= 8; v++)
    await runMigrations({
      dataDir: d,
      migrations: Array.from({ length: v }, (_, i) => touch(i + 1)),
      log: quiet,
    })
  const all = await listSnapshots(d)
  assert.deepEqual(all.map((s) => s.dataVersion).sort(), [3, 4, 5, 6, 7], '升级之前的数据版本，最老的两份清掉了')
  assert.equal(pickSnapshot(all, 5)?.dataVersion, 5)
  assert.equal(pickSnapshot(all, 2), undefined)
})

test('每个迁移都写了旧版本会看不到什么：退回确认框和页面提示都靠它', () => {
  for (const m of MIGRATIONS) assert.ok(m.older?.(), `${m.version}-${m.name} 没写 older`)
})

test('0014 工作流「待你决定」：挂 panel 警告的旧消息换成能回答的 flowAsk，别的报错不动', async () => {
  const d = usedDir(MIN_DATA_VERSION)
  write(path.join(d, 'data-version.json'), { version: 13, history: [] })
  const dir = path.join(d, 'tasks', 'projects', 'p')
  write(path.join(dir, 'w.json'), task('w', { projectId: 'p', mode: 'workflow' }))
  const ask = {
    id: 'a1',
    role: 'system',
    step: 'impl',
    text: '待你决定：Agent 想问「Q1；Q2」。提问关着没有弹给你……',
    tools: [],
    at: '',
    alert: { kind: 'panel', level: 'warn', detail: 'Q1；Q2' },
  }
  const real = {
    ...ask,
    id: 'e1',
    text: '面板处理消息时出错',
    alert: { kind: 'panel', level: 'error', detail: 'boom' },
  }
  const conv = [message('u1', 'user', 'hi'), ask, real].map((m) => JSON.stringify(m)).join('\n') + '\n'
  write(path.join(dir, 'w.messages.jsonl'), conv)
  await runMigrations({ dataDir: d, log: quiet })
  const msgs = parseMessagesJsonl(readFileSync(path.join(dir, 'w.messages.jsonl'), 'utf8')).messages
  const a = msgs.find((m) => m.id === 'a1')!
  assert.equal(a.alert, undefined)
  assert.deepEqual(
    a.flowAsk?.questions.map((q) => q.question),
    ['Q1', 'Q2'],
  )
  assert.equal(msgs.find((m) => m.id === 'e1')?.alert?.kind, 'panel', '真正的面板报错不动')
  assert.equal(msgs.length, 3)
  const after = readFileSync(path.join(dir, 'w.messages.jsonl'), 'utf8')
  write(path.join(d, 'data-version.json'), { version: 13, history: [] })
  await runMigrations({ dataDir: d, log: quiet })
  assert.equal(readFileSync(path.join(dir, 'w.messages.jsonl'), 'utf8'), after, '幂等')
})

test('0015 cherry-pick 目标改成列表：旧的单个值变成一项，空的去掉，已有列表合并不重复，重跑不变', async () => {
  const { DATA_FILES } = await import('../store.ts')
  const d = usedDir(MIN_DATA_VERSION)
  write(path.join(d, 'data-version.json'), { version: 14, history: [] })
  const file = path.join(d, DATA_FILES['projects.json'])
  write(file, [
    { id: 'p4', path: '/w/a', cherryPick: 'G:\\Project\\main' },
    { id: 'empty', path: '/w/b', cherryPick: '  ' },
    { id: 'both', path: '/w/c', cherryPick: 'release', cherryPickTargets: ['release', 'hotfix'] },
    { id: 'none', path: '/w/d' },
  ])
  await runMigrations({ dataDir: d, log: quiet })
  const read = () =>
    Object.fromEntries((json(file) as { id: string }[]).map((p) => [p.id, p])) as Record<
      string,
      Record<string, unknown>
    >
  const by = read()
  assert.deepEqual(by.p4.cherryPickTargets, ['G:\\Project\\main'])
  assert.ok(!('cherryPick' in by.p4))
  assert.ok(!('cherryPickTargets' in by.empty) && !('cherryPick' in by.empty))
  assert.deepEqual(by.both.cherryPickTargets, ['release', 'hotfix'])
  assert.deepEqual(by.none, { id: 'none', path: '/w/d' })
  write(path.join(d, 'data-version.json'), { version: 14, history: [] })
  await runMigrations({ dataDir: d, log: quiet })
  assert.deepEqual(read(), by)
})

test('0016 waitAfter 换成对话之间的等待：带上前置的标题，空的去掉，重跑不变', async () => {
  const d = usedDir(MIN_DATA_VERSION)
  write(path.join(d, 'data-version.json'), { version: 15, history: [] })
  const dir = path.join(d, 'tasks', 'projects', 'p')
  write(path.join(dir, 'A.json'), task('A', { projectId: 'p', parentTaskId: 'P', title: '改接口' }))
  write(
    path.join(dir, 'B.json'),
    task('B', { projectId: 'p', parentTaskId: 'P', title: '改页面', stopReason: 'after', waitAfter: ['A'] }),
  )
  write(path.join(dir, 'C.json'), task('C', { projectId: 'p', parentTaskId: 'P', waitAfter: [] }))
  await runMigrations({ dataDir: d, log: quiet })
  const b = json(path.join(dir, 'B.json')) as Record<string, any>
  assert.ok(!('waitAfter' in b))
  assert.equal(b.watch.waits.length, 1)
  assert.deepEqual(b.watch.waits[0].targets, [{ id: 'A', title: '改接口' }])
  assert.equal(b.watch.waits[0].then, 'start')
  const c = json(path.join(dir, 'C.json')) as Record<string, unknown>
  assert.ok(!('waitAfter' in c) && !('watch' in c))
  const before = readFileSync(path.join(dir, 'B.json'), 'utf8')
  write(path.join(d, 'data-version.json'), { version: 15, history: [] })
  await runMigrations({ dataDir: d, log: quiet })
  assert.equal(readFileSync(path.join(dir, 'B.json'), 'utf8'), before, '幂等')
  const { Task } = await import('../../shared/schema.ts')
  const parsed = Task.parse(b)
  const { waitingAfter } = await import('../../shared/children/after.ts')
  assert.equal(waitingAfter({ ...parsed, status: 'stopped' }), true)
})

test('0018 生图设置：imageGen 删掉，改过的原画还原门槛搬进 UI 设计插件设置，默认值不搬，插件里已有的不覆盖，重跑不变', async () => {
  const d = usedDir(MIN_DATA_VERSION)
  write(path.join(d, 'data-version.json'), { version: 17, history: [] })
  const file = path.join(d, 'settings.json')
  write(file, {
    theme: 'dark',
    imageGen: { cli: 'codex', concurrency: 5, local: { port: 8188 } },
    designRestore: { posPx: 4, posRatio: 0.95, assetSim: 0.8, parts: false },
    plugins: { 'ui-design': { enabled: true, config: { partImageMode: 'auto', assetSim: 0.9 } } },
  })
  await runMigrations({ dataDir: d, log: quiet })
  const s = json(file) as Record<string, any>
  assert.ok(!('imageGen' in s) && !('designRestore' in s))
  assert.equal(s.theme, 'dark')
  assert.deepEqual(s.plugins['ui-design'], {
    enabled: true,
    config: { partImageMode: 'auto', assetSim: 0.9, posPx: 4, parts: false },
  })
  const before = readFileSync(file, 'utf8')
  write(path.join(d, 'data-version.json'), { version: 17, history: [] })
  await runMigrations({ dataDir: d, log: quiet })
  assert.equal(readFileSync(file, 'utf8'), before, '幂等')
})

test('0019 角色对话换过的模型并进对话自己选的 CLI / 模型：已选的不覆盖，工作流只去掉旧字段，重跑不变', async () => {
  const d = usedDir(MIN_DATA_VERSION)
  write(path.join(d, 'data-version.json'), { version: 18, history: [] })
  const dir = path.join(d, 'tasks', 'chats')
  write(
    path.join(dir, 'A.json'),
    task('A', { agentId: 'r', cli: '', model: '', modelOverride: { cli: 'claude', model: 'sonnet' } }),
  )
  write(
    path.join(dir, 'B.json'),
    task('B', { agentId: 'r', cli: 'codex', model: 'gpt', modelOverride: { cli: 'claude', model: 'sonnet' } }),
  )
  write(path.join(dir, 'C.json'), task('C', { mode: 'workflow', modelOverride: { cli: 'claude', model: 'sonnet' } }))
  write(path.join(dir, 'D.json'), task('D', { agentId: 'r', cli: '', model: '' }))
  await runMigrations({ dataDir: d, log: quiet })
  const a = json(path.join(dir, 'A.json'))
  assert.ok(!('modelOverride' in a))
  assert.equal(a.cli, 'claude')
  assert.equal(a.model, 'sonnet')
  const b = json(path.join(dir, 'B.json'))
  assert.deepEqual([b.cli, b.model, 'modelOverride' in b], ['codex', 'gpt', false])
  const c = json(path.join(dir, 'C.json'))
  assert.ok(!('modelOverride' in c) && !c.model)
  const before = readFileSync(path.join(dir, 'A.json'), 'utf8')
  write(path.join(d, 'data-version.json'), { version: 18, history: [] })
  await runMigrations({ dataDir: d, log: quiet })
  assert.equal(readFileSync(path.join(dir, 'A.json'), 'utf8'), before, '幂等')
})

test('0021 远程桌面「面板打开时自动连接」默认改关：开着的关掉一次，别的字段不动，没有配置文件的不建，之后自己打开的保留', async () => {
  const d = usedDir(MIN_DATA_VERSION)
  write(path.join(d, 'data-version.json'), { version: 20, history: [] })
  const file = path.join(d, 'frp', 'config.json')
  write(file, { host: '203.0.113.24', autoConnect: true, deployed: { version: '0.72.0' } })
  await runMigrations({ dataDir: d, log: quiet })
  assert.deepEqual(json(file), { host: '203.0.113.24', autoConnect: false, deployed: { version: '0.72.0' } })
  // 迁移之后用户自己打开的保留：版本号已经过了 21，不再跑
  write(file, { host: '203.0.113.24', autoConnect: true })
  await runMigrations({ dataDir: d, log: quiet })
  assert.equal(json(file).autoConnect, true)
  // 没用过远程桌面的不建配置文件
  const e = usedDir(MIN_DATA_VERSION)
  write(path.join(e, 'data-version.json'), { version: 20, history: [] })
  await runMigrations({ dataDir: e, log: quiet })
  assert.equal(existsSync(path.join(e, 'frp', 'config.json')), false)
})

test('0022 按项目的技能并进面板的技能库：按 CLI 分开的并成一份，同名的后一份改名不丢，旧目录清掉', async () => {
  const d = usedDir(MIN_DATA_VERSION)
  write(path.join(d, 'data-version.json'), { version: 21, history: [] })
  const md = (p: string, text: string) => {
    mkdirSync(path.dirname(p), { recursive: true })
    writeFileSync(p, text)
  }
  md(path.join(d, 'project-skills/claude/a/SKILL.md'), 'claude 的 a')
  md(path.join(d, 'project-skills/claude/a/refs/x.md'), 'x')
  md(path.join(d, 'project-skills/codex/a/SKILL.md'), 'codex 的 a')
  md(path.join(d, 'project-skills/codex/b/SKILL.md'), 'b')
  await runMigrations({ dataDir: d, log: quiet })
  const read = (rel: string) => readFileSync(path.join(d, 'user-skills', rel), 'utf8')
  assert.deepEqual(
    [read('a/SKILL.md'), read('a/refs/x.md'), read('a-codex/SKILL.md'), read('b/SKILL.md')],
    ['claude 的 a', 'x', 'codex 的 a', 'b'],
  )
  assert.equal(existsSync(path.join(d, 'project-skills')), false)
})

test('0024 用户结束过、阶段没跟着变的运行：改成已终止、不补信，发起它的计划停在先问用户；退回重跑过的只去掉标记，重跑不变', async () => {
  const { Task } = await import('../../shared/schema.ts')
  const { flowOver } = await import('../../shared/flow/index.ts')
  const { askFirst } = await import('../../shared/plan/ask-first.ts')
  const { planStalled } = await import('../../shared/task.ts')
  const d = usedDir(MIN_DATA_VERSION)
  const from = () => write(path.join(d, 'data-version.json'), { version: 23, history: [] })
  from()
  const dir = path.join(d, 'tasks', 'projects', 'p')
  const at = '2026-12-20T08:00:00.000Z'
  const node = (id: string, status: string, extra = {}) => ({
    id,
    nodeId: id,
    title: id,
    agentId: '',
    status,
    ...extra,
  })
  const run = (id: string, phase: string, owner: string, nodes: unknown[], extra = {}) =>
    write(path.join(dir, `${id}.json`), {
      ...task(id, { projectId: 'p', mode: 'workflow', updatedAt: at }),
      flowClosed: true,
      flowRun: { owner, workflowName: 'w', kind: 'change', input: 'x', phase },
      steps: nodes,
      runs: [{ id: 1, trigger: 'start', status: 'failed', startedAt: at }],
      ...extra,
    })
  const wait = (ref: string) => ({ kind: 'workflow', ref, label: ref, state: 'waiting' })
  const step = (id: string, status: string, waits: unknown[] = []) => ({ id, title: id, status, waits })
  const owner = (id: string, steps: unknown[], extra = {}) =>
    write(path.join(dir, `${id}.json`), {
      ...task(id, { projectId: 'p' }),
      plans: [{ id: `${id}-plan`, steps, createdAt: at }],
      ...extra,
    })
  run('R1', 'failed', 'A', [node('impl', 'done'), node('check', 'skipped', { awaitConfirm: true })])
  owner('A', [step('做登录页', 'waiting', [wait('R1')]), step('推送', 'pending')])
  // 结束以后又退回重跑、停在一半的：没有结束，父计划接着等它
  run('R2', 'running', 'B', [node('impl', 'pending')])
  owner('B', [step('做注册页', 'waiting', [wait('R2')])])
  // 做完了待合回的、没有父对话的、父对话的文件坏了的
  run('R3', 'ready', '', [node('impl', 'done')])
  run('R4', 'confirm', '', [node('impl', 'skipped')], { status: 'stopped' })
  run('R5', 'running', 'BAD', [node('impl', 'skipped')])
  write(path.join(dir, 'BAD.json'), '{ 写到一半')
  const ready = readFileSync(path.join(dir, 'R3.json'), 'utf8')
  await runMigrations({ dataDir: d, log: quiet })

  const read = (id: string) => Task.parse(json(path.join(dir, `${id}.json`)))
  const [r1, a, r2, b] = ['R1', 'A', 'R2', 'B'].map(read)
  assert.deepEqual([r1.flowRun!.phase, r1.flowRun!.told, r1.runs?.[0].status], ['cancelled', 'cancelled', 'stopped'])
  assert.deepEqual([r1.steps[1].awaitConfirm, r1.runs?.[0].endedAt], [false, at])
  assert.equal(askFirst(a)?.title, '做登录页')
  assert.match(a.plans[0].steps[0].note, /用户结束了这次运行，没做完/)
  assert.equal(a.plans[0].steps[1].status, 'pending')
  assert.equal(planStalled(a), false, '不推着它去推送')
  assert.deepEqual([flowOver(r2), r2.flowRun!.phase, r2.steps[0].status], [false, 'running', 'pending'])
  assert.deepEqual([b.plans[0].steps[0].status, askFirst(b)], ['waiting', undefined])
  assert.equal(readFileSync(path.join(dir, 'R3.json'), 'utf8'), ready, '待合回的不动')
  assert.deepEqual([read('R4').flowRun!.phase, read('R4').status], ['cancelled', 'done'])
  assert.equal(read('R5').flowRun!.phase, 'cancelled', '发起它的对话文件坏了（读盘时留档挪走），不影响它自己')
  assert.equal(wholeBackups(d).length, 1, '改之前整份备份过')

  const before = readdirSync(dir).map((f) => readFileSync(path.join(dir, f), 'utf8'))
  from()
  await runMigrations({ dataDir: d, log: quiet })
  assert.deepEqual(
    readdirSync(dir).map((f) => readFileSync(path.join(dir, f), 'utf8')),
    before,
    '幂等',
  )
})

test('0024 改到一半断了：父对话的计划已经收过口、运行还没改，重跑接着收完，计划不改第二遍', async () => {
  const { liftOwnerPlan, liftEndedRun, endedRun } = await import('./0024-ended-runs.ts')
  const run: Record<string, unknown> = {
    id: 'R',
    flowClosed: true,
    flowRun: { owner: 'A', phase: 'failed' },
    steps: [],
  }
  const owner: Record<string, unknown> = {
    id: 'A',
    plans: [
      {
        id: 'p',
        createdAt: '2026-12-20T08:00:00.000Z',
        steps: [{ id: '1', title: '做', status: 'waiting', waits: [{ kind: 'workflow', ref: 'R', state: 'waiting' }] }],
      },
    ],
  }
  assert.ok(liftOwnerPlan(owner, ['R']))
  assert.equal(endedRun(run), 'ended', '运行还没改，重跑时认得出来')
  assert.equal(liftOwnerPlan(owner, ['R']), false)
  assert.ok(liftEndedRun(run))
  assert.equal(liftEndedRun(run), false)
  // 计划读不通的不改，别把它换成半份
  const odd = {
    plans: [{ steps: [{ title: '做', status: '乱写', waits: [{ kind: 'workflow', ref: 'R', state: 'waiting' }] }] }],
  }
  assert.equal(liftOwnerPlan(odd, ['R']), false)
})

test('0025 合并掉的技能：设置换到接替的名下，没有接替的去掉；用户自己的同名技能不动，重跑不变', async () => {
  const { HooksData } = await import('../../shared/hooks/defs.ts')
  const d = usedDir(MIN_DATA_VERSION)
  const at24 = () => write(path.join(d, 'data-version.json'), { version: 24, history: [] })
  at24()
  const [hooksFile, docFile, projectsFile] = [
    'config/hooks.json',
    'config/shared-doc.json',
    'projects/projects.json',
  ].map((f) => path.join(d, f))
  const cpp = { kind: 'edit', value: '**/*.cpp' }
  const lib = { kind: 'edit', value: 'lib/**' }
  write(hooksFile, {
    builtins: { 'skill-push': false },
    skills: {
      // 勾过「每个对话都带」、又自己给默认不推的配了条件：接替的照样带、照样按这个条件推
      brainstorming: { always: true, on: true, when: [cpp] },
      // 默认就推的改了条件：加进接替者自己的条件里，接替者原来的不丢
      'verification-before-completion': { when: [lib] },
      // 关掉的是那一份，接替的正文多得多，不跟着关
      'lua-architecture': { on: false, when: [lib] },
      // 接替的被用户关了：搬「每个对话都带」，不替他打开自动推
      'task-records': { always: true, on: true, when: [lib] },
      'project-documentation': { on: false },
      'project-structure': { always: true },
      openspec: { always: true },
    },
  })
  // 只去掉旧名字：task-records 接替的 project-documentation 用户当时留着没取消，照样列
  write(docFile, { body: '我的约定', skillsOff: ['task-records', 'openspec', 'project-structure', 'grilling'] })
  write(projectsFile, [
    { id: 'p', workflowParams: { general: { projectStructure: 'project-structure', docRoot: 'docs' }, x: {} } },
    { id: 'q', workflowParams: { ue: { projectStructure: 'ue-project-structure' } } },
  ])
  assert.equal((await runMigrations({ dataDir: d, log: quiet })).ran[0], '0025-retired-skills')

  const { skills, builtins } = HooksData.parse(json(hooksFile))
  assert.deepEqual(builtins, { 'skill-push': false }, '别的设置不动')
  assert.deepEqual(Object.keys(skills).sort(), ['grilling', 'openspec', 'project-documentation', 'project-testing'])
  assert.deepEqual(skills.grilling, { always: true, on: true, when: [cpp] })
  assert.equal(skills['project-testing'].on, undefined)
  const when = skills['project-testing'].when!
  assert.deepEqual(when.at(-1), lib)
  assert.ok(when.length > 1 && when.some((w) => w.kind === 'command' && w.value === 'test'), '默认条件还在')
  assert.deepEqual(skills['project-documentation'], { on: false, always: true })
  assert.deepEqual(skills.openspec, { always: true })
  assert.deepEqual(json(docFile), { body: '我的约定', skillsOff: ['openspec', 'grilling'] })
  assert.deepEqual(
    json(projectsFile).map((p: { workflowParams: unknown }) => p.workflowParams),
    [{ general: { docRoot: 'docs' }, x: {} }, { ue: { projectStructure: 'ue-project-structure' } }],
  )

  const files = [hooksFile, docFile, projectsFile]
  const before = files.map((f) => readFileSync(f, 'utf8'))
  at24()
  await runMigrations({ dataDir: d, log: quiet })
  assert.deepEqual(
    files.map((f) => readFileSync(f, 'utf8')),
    before,
    '幂等',
  )

  // 用户自己有个技能恰好也叫这个：设置说的是他那一份，不换
  write(path.join(d, 'user-skills', 'brainstorming', 'SKILL.md'), '我自己的')
  write(hooksFile, { skills: { brainstorming: { always: true } } })
  write(docFile, { skillsOff: ['brainstorming'] })
  at24()
  await runMigrations({ dataDir: d, log: quiet })
  assert.deepEqual(json(hooksFile).skills, { brainstorming: { always: true } })
  assert.deepEqual(json(docFile).skillsOff, ['brainstorming'])
})

test('0025 条件合起来超过一个技能的上限：截到上限，不能让整份钩子配置读不出来', async () => {
  const { liftSkillOverrides } = await import('./0025-retired-skills.ts')
  const { HooksData } = await import('../../shared/hooks/defs.ts')
  const when = Array.from({ length: 20 }, (_, i) => ({ kind: 'edit', value: `a${i}/**` }))
  const hooks: Record<string, unknown> = { skills: { 'lua-architecture': { when } } }
  assert.deepEqual(liftSkillOverrides(hooks), ['lua-architecture'])
  const got = HooksData.parse(hooks).skills['lua-code-style'].when!
  assert.equal(got.length, 20)
  assert.deepEqual(got[0], { kind: 'edit', value: '**/*.lua' }, '接替者自己的条件排在前面，不会被挤掉')
})

test('0026 挂载换成新的格式：旧账本一条变一处、配置不动；关掉的技能记成每个 Agent 都没勾；重跑和已有勾选的不变', async () => {
  const { MountLedger } = await import('../../shared/mounts/ledger.ts')
  const { MountPicks } = await import('../../shared/mounts/picks.ts')
  const d = usedDir(MIN_DATA_VERSION)
  const [ledger, picks, doc] = ['agent-mounts', 'mount-picks', 'shared-doc'].map((n) =>
    path.join(d, `config/${n}.json`),
  )
  const go = async () => {
    write(path.join(d, 'data-version.json'), { version: 25, history: [] })
    await runMigrations({ dataDir: d, log: quiet })
  }
  // 没挂过、没关过技能的：一个文件都不多建
  await go()
  assert.deepEqual(
    [ledger, picks].map((f) => existsSync(f!)),
    [false, false],
  )

  const at = '2026-12-01T00:00:00.000Z'
  const claude = { file: '/h/.claude/CLAUDE.md', hash: 'a', style: 'import', at, pad: 2 }
  const codex = { file: '/h/.codex/AGENTS.md', hash: 'b', style: 'pointer', at }
  write(ledger!, { claude, codex, broken: { file: 1 } })
  // verification-before-completion 已经并进别的技能：没有这一个可勾，不带过去
  write(doc!, { body: '我的约定', skillsOff: ['grilling', 'verification-before-completion', 'coding-standards'] })
  await go()
  const lifted = json(ledger!)
  assert.deepEqual(MountLedger.parse(lifted), lifted)
  assert.deepEqual(lifted.agents.claude, {
    via: 'doc',
    at,
    writes: [{ kind: 'doc', file: claude.file, hash: 'a', style: 'import', pad: 2 }],
    created: [claude.file],
    clients: {},
  })
  assert.deepEqual(Object.keys(lifted.agents), ['claude', 'codex'], '读不懂的一条不带')
  const got = MountPicks.parse(json(picks!))
  assert.deepEqual(Object.keys(got.agents).sort(), ['claude', 'codex', 'commandcode', 'pi'])
  assert.deepEqual(got.agents.codex, { on: [], off: ['skill:coding-standards', 'skill:grilling'], seen: [] })
  assert.equal(json(doc!).body, '我的约定')
  assert.ok(json(doc!).skillsOff.includes('grilling'), '还没换过来的那份技能目录照旧按它列')

  // 用户后来改过勾选：再跑（导入备份会重跑）不盖掉；退回旧版本又挂过一次的，那一条也收进来
  got.agents.codex = { on: ['skill:grilling'], off: [], seen: [] }
  write(picks!, got)
  write(ledger!, {
    ...lifted,
    agents: { claude: lifted.agents.claude },
    pi: { ...codex, file: '/h/.pi/agent/AGENTS.md' },
  })
  await go()
  assert.deepEqual(json(picks!), got)
  assert.deepEqual(Object.keys(json(ledger!).agents), ['claude', 'pi'])
  const last = readFileSync(ledger!, 'utf8')
  await go()
  assert.equal(readFileSync(ledger!, 'utf8'), last)
})

test('0027 GameTest 两个技能并成一个：用户加的条件和「每个对话都带」换过去，默认条件不带、关掉的只关旧的，重跑不变', async () => {
  const { HooksData } = await import('../../shared/hooks/defs.ts')
  const { liftGametestSkill } = await import('./0027-gametest-skill.ts')
  const [OLD, HEIR] = ['ue-gametest-verify', 'ue-gametest-authoring']
  const run = { kind: 'tool', value: 'ue_gametest' }
  const lua = { kind: 'edit', value: '**/*.lua' }
  const mine = { kind: 'edit', value: 'Config/**' }
  const lift = (skills: Record<string, unknown>) => {
    const hooks = structuredClone({ skills })
    const did = liftGametestSkill(hooks)
    const out = HooksData.parse(hooks).skills
    assert.equal(liftGametestSkill(hooks), false, '再跑一次不动')
    return { did, out }
  }
  // 条件是整份换掉存的：里面混着旧技能的默认条件，只搬用户自己加的
  assert.deepEqual(lift({ [OLD]: { always: true, when: [lua, mine] }, openspec: { always: true } }), {
    did: true,
    out: { [HEIR]: { always: true, when: [run, mine] }, openspec: { always: true } },
  })
  // 接替者被用户关了：不加条件、不替他打开
  assert.deepEqual(lift({ [OLD]: { when: [mine] }, [HEIR]: { on: false } }).out, { [HEIR]: { on: false } })
  // 旧的被关了：接替的照默认，旧名字的「关」留着（旧版插件里它还在）
  assert.deepEqual(lift({ [OLD]: { on: false, when: [mine] } }), { did: true, out: { [OLD]: { on: false } } })
  assert.deepEqual(lift({ [OLD]: { on: false } }), { did: false, out: { [OLD]: { on: false } } })
  assert.equal(liftGametestSkill({}), false)

  // 走一遍真的迁移；用户自己有同名技能时设置说的是他那一份，不换
  const d = usedDir(MIN_DATA_VERSION)
  const file = path.join(d, 'config/hooks.json')
  const go = async () => {
    write(path.join(d, 'data-version.json'), { version: 26, history: [] })
    await runMigrations({ dataDir: d, log: quiet })
    return json(file).skills
  }
  write(file, { skills: { [OLD]: { always: true } } })
  assert.deepEqual(await go(), { [HEIR]: { always: true } })
  write(path.join(d, 'user-skills', OLD, 'SKILL.md'), '我自己的')
  write(file, { skills: { [OLD]: { always: true } } })
  assert.deepEqual(await go(), { [OLD]: { always: true } })
})
