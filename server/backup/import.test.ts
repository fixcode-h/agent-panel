import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { rename } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { beforeEach, test } from 'node:test'
import { setLang } from '../../shared/i18n.ts'

// 导入会写数据目录：换成临时目录，不碰真实的用户数据
const dir = path.join(mkdtempSync(path.join(tmpdir(), 'agent-panel-import-')), 'data')
process.env.AGENT_PANEL_DATA = dir

const { Hono } = await import('hono')
const { dataApi } = await import('../data.ts')
const { onReset } = await import('../store.ts')
const { importFiles, importRecords, importsSeen, recoverImports } = await import('./import.ts')
// 下面核对报错的原话：引入 data.ts 时 server/lang.ts 按 LANG 定了语言（CI 上是英文），引完再固定成中文
setLang('zh')
type Deps = Parameters<typeof dataApi>[0]

const app = (o: Partial<Deps> = {}) => {
  const memory = { snapshot: async () => ({}) } as unknown as Deps['memory']
  return new Hono().route('/data', dataApi({ running: () => 0, memory, ...o }))
}
const write = (rel: string, text: string) => {
  mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
  writeFileSync(path.join(dir, rel), text)
}
const read = (rel: string) => readFileSync(path.join(dir, rel), 'utf8')
const has = (rel: string) => existsSync(path.join(dir, rel))
const b64 = (files: Record<string, string>) =>
  Object.fromEntries(Object.entries(files).map(([k, v]) => [k, Buffer.from(v).toString('base64')]))
const post = async (kinds: string[], files: Record<string, string>, o?: Partial<Deps>) => {
  const res = await app(o).request('/data/import', {
    method: 'POST',
    body: JSON.stringify({ app: 'agent-panel', version: 1, exportedAt: '2026-01-01T00:00:00.000Z', kinds, files }),
  })
  return { status: res.status, body: (await res.json().catch(() => ({}))) as { error?: string; dir?: string } }
}
const imports = () => readdirSync(path.join(dir, 'backup')).filter((n) => n.startsWith('import-'))

beforeEach(() => {
  rmSync(dir, { recursive: true, force: true })
  write('data-version.json', '{"version":999,"history":[]}')
  write('config/agents.json', '[]')
  write('projects/projects.json', '[]')
  write('tasks/keep.json', 'old')
  write('uploads/pic.png', 'old')
})

test('写到一半失败：现有的数据一个字节不动，报错说清楚没有变', async () => {
  // 同一个名字又当文件又当目录：写第二个时必然失败，和磁盘写满、文件被占用一样停在半路
  const r = await post(['tasks'], b64({ 'tasks/a': 'new', 'tasks/a/b.json': 'new' }))
  assert.equal(r.status, 500)
  assert.match(r.body.error!, /现有的数据没有变/)
  assert.equal(read('tasks/keep.json'), 'old')
  assert.deepEqual(imports(), [], '写了一半的暂存也清掉')
})

test('备份里有一个文件的内容不完整：不导入', async () => {
  const r = await post(['tasks'], { ...b64({ 'tasks/a.json': '{}' }), 'tasks/b.json': 'e30#broken' })
  assert.equal(r.status, 400)
  assert.match(r.body.error!, /tasks\/b\.json/)
  assert.equal(read('tasks/keep.json'), 'old')
})

test('换好以后旧数据留在 backup/import-…，只换备份里带的几类，内存缓存作废', async () => {
  let resets = 0
  onReset(() => {
    resets++
  })
  const r = await post(['tasks'], b64({ 'tasks/new.json': 'new' }))
  assert.equal(r.status, 200, r.body.error ?? '')
  assert.equal(read('tasks/new.json'), 'new')
  assert.ok(!has('tasks/keep.json'), '带了的那一类整体换掉')
  assert.equal(read('uploads/pic.png'), 'old', '没带的那几类不动')
  assert.equal(read('config/agents.json'), '[]')
  assert.equal(readFileSync(path.join(r.body.dir!, 'tasks/keep.json'), 'utf8'), 'old')
  assert.ok(!existsSync(path.join(r.body.dir!, '.new')), '暂存已经清掉')
  assert.ok(resets > 0)
  const [rec] = await importRecords()
  assert.deepEqual([rec.dir, rec.state, rec.kinds], [r.body.dir, 'kept', ['tasks']])
})

test('导入别处的备份：记着这台电脑上装了、写了什么的账本沿用本机的，备份里的不要', async () => {
  const mine = '[{"skill":"demo","agent":"codex","dir":"/home/me/.agents/skills/demo"}]'
  write('config/agent-installs.json', mine)
  const other = {
    'config/agents.json': '["别处的角色"]',
    'config/agent-installs.json': '[{"skill":"other","agent":"codex","dir":"D:/other"}]',
    'config/agent-mounts.json': '{"codex":{"file":"D:/other/AGENTS.md"}}',
  }
  const r = await post(['config'], b64(other))
  assert.equal(r.status, 200, r.body.error ?? '')
  assert.equal(read('config/agents.json'), other['config/agents.json'], '其余配置照旧整体换掉')
  assert.equal(read('config/agent-installs.json'), mine)
  assert.ok(!has('config/agent-mounts.json'), '本机没挂载过，不把别处的当成自己的')
})

test('旧数据只留最近 3 份，迁移的备份不受影响', async () => {
  write('backup/0014-flow-ask/tasks/x.json', 'migration')
  const dirs: string[] = []
  for (let i = 0; i < 4; i++) dirs.push((await post(['uploads'], b64({ 'uploads/n.txt': String(i) }))).body.dir!)
  assert.ok(!existsSync(dirs[0]), '最早的那份删掉')
  assert.equal(imports().length, 3)
  assert.equal(readFileSync(path.join(dirs[3], 'uploads/n.txt'), 'utf8'), '2')
  assert.ok(has('backup/0014-flow-ask/tasks/x.json'))
})

/** 第 n 次改名时出错（fail）或就停在那儿（hang，等于进程死在这一步） */
const renameAt = (n: number, act: 'fail' | 'hang') => {
  let i = 0
  return (async (from: string, to: string) => {
    if (++i === n) {
      if (act === 'hang') return new Promise<void>(() => {})
      throw Object.assign(new Error('disk error'), { code: 'EIO' })
    }
    return rename(from, to)
  }) as typeof rename
}
const both = {
  dataDir: dir,
  kinds: ['tasks', 'uploads'],
  // config 原来有、备份里没有；extra 原来没有、备份里带来的
  paths: ['tasks', 'uploads', 'config', 'extra'],
  files: b64({ 'tasks/new.json': 'new', 'uploads/new.png': 'new', 'extra/x': 'new' }),
}
/** 数据目录和导入之前一模一样 */
const untouched = () => {
  assert.deepEqual(readdirSync(path.join(dir, 'tasks')), ['keep.json'])
  assert.deepEqual(readdirSync(path.join(dir, 'uploads')), ['pic.png'])
  assert.equal(read('config/agents.json'), '[]')
  assert.ok(!has('extra'))
  assert.equal(JSON.parse(read('data-version.json')).version, 999)
}

test('换目录换到哪一步出错都换回原样', async () => {
  // 一共 6 次改名：tasks 挪走、换上，uploads 挪走、换上，config 挪走，extra 换上
  for (let n = 1; n <= 6; n++) {
    await assert.rejects(importFiles({ ...both, rename: renameAt(n, 'fail') }), /已经换回原来的数据：disk error/)
    untouched()
    assert.deepEqual(imports(), [], `第 ${n} 步：换回之后不留东西`)
  }
  // 换上之后迁移没成也一样换回，迁移改过的版本号也要换回来
  const after = async () => {
    write('data-version.json', '{"version":14}')
    throw new Error('migrate failed')
  }
  await assert.rejects(importFiles({ ...both, after }), /已经换回原来的数据：migrate failed/)
  untouched()
})

test('换到一半面板退出：下次启动换回原样并提示一次；没开始换的只清掉暂存', async () => {
  for (let n = 1; n <= 6; n++) {
    void importFiles({ ...both, rename: renameAt(n, 'hang') })
    // 等它走到停住的那一步：标记写成 swapping 之后才开始改名
    for (let i = 0; i < 200 && !(await importRecords()).some((r) => r.state === 'stuck'); i++)
      await new Promise((r) => setTimeout(r, 5))
    await new Promise((r) => setTimeout(r, 30))
    await recoverImports()
    untouched()
    assert.deepEqual(
      (await importRecords()).map((r) => r.state),
      ['recovered'],
    )
    // 再启动一次不会又换一遍：这时数据目录里的已经是用户新写的
    write('extra/mine', 'mine')
    await recoverImports()
    assert.equal(read('extra/mine'), 'mine')
    await importsSeen()
    assert.deepEqual(await importRecords(), [], '看过就不再提示')
    rmSync(path.join(dir, 'extra'), { recursive: true })
    rmSync(path.join(dir, 'backup'), { recursive: true })
  }
  write('backup/import-20260101-000000/import.json', '{"state":"staging","at":"2026-01-01","kinds":[],"paths":[]}')
  write('backup/import-mine/readme.txt', 'not ours')
  await recoverImports()
  assert.deepEqual(imports(), ['import-mine'], '没有标记的目录不是面板建的，不动')
})

test('换不回来时旧数据留着、说清在哪，换回来之前不让再导入', async () => {
  let broken = true
  const io = (async (from: string, to: string) => {
    // tasks 已经挪走了，之后再动它都失败
    if (broken && (from.includes('.new') || to === path.join(dir, 'tasks'))) throw new Error('locked')
    return rename(from, to)
  }) as typeof rename
  const err: Error = await importFiles({ ...both, rename: io }).then(
    () => assert.fail('应该失败'),
    (e) => e,
  )
  const [rec] = await importRecords()
  assert.equal(rec.state, 'stuck')
  assert.ok(err.message.includes(rec.dir), err.message)
  assert.equal(readFileSync(path.join(rec.dir, 'tasks/keep.json'), 'utf8'), 'old')
  assert.equal((await post(['tasks'], b64({ 'tasks/n.json': 'n' }))).status, 409)
  broken = false
  await recoverImports()
  untouched()
})

test('换回原样时被占用、等的那会儿别处又写出同名目录：挪开它接着换，不卡在一半', async () => {
  let tries = 0
  const io = (async (from: string, to: string) => {
    if (from.includes('.new')) throw new Error('disk error')
    if (to === path.join(dir, 'tasks') && ++tries === 1) {
      write('tasks/stray.json', 'written meanwhile')
      throw Object.assign(new Error('locked'), { code: 'EPERM' })
    }
    return rename(from, to)
  }) as typeof rename
  await assert.rejects(importFiles({ ...both, rename: io }), /已经换回原来的数据：disk error/)
  assert.equal(tries, 2)
  untouched()
})

test('写暂存的时候有任务开始了：不换', async () => {
  let n = 0
  // 接口开头问两次，写完暂存换上之前再问一次
  const r = await post(['tasks'], b64({ 'tasks/n.json': 'n' }), { running: () => (++n > 2 ? 1 : 0) })
  assert.equal(r.status, 409)
  assert.equal(read('tasks/keep.json'), 'old')
})

test('要导出的数据一个文件装不下：说清楚多大、怎么办，不抛 Invalid string length', async () => {
  write('tasks/big.json', 'x'.repeat(3000))
  const get = async (kinds: string, maxBackupChars: number) => {
    const res = await app({ maxBackupChars }).request(`/data/export?kinds=${kinds}`)
    return { status: res.status, body: (await res.json()) as { error?: string } }
  }
  const many = await get('tasks,uploads', 3500)
  assert.equal(many.status, 413)
  assert.match(many.body.error!, /分几次导出/)
  assert.ok(many.body.error!.includes(dir), '说清数据目录在哪')
  assert.match((await get('tasks', 3500)).body.error!, /直接复制整个数据目录/)
  assert.equal((await get('uploads', 3500)).status, 200)
  assert.equal((await get('tasks,uploads', 8000)).status, 200)
})

test('算大小时没超、拼起来才超（期间文件又变大了）：同一句说明，上限写对', async (t) => {
  const real = JSON.stringify
  // 真造几百 MB 太慢：拼整份备份那一下照 V8 的样子抛
  t.mock.method(JSON, 'stringify', (...a: Parameters<typeof real>) => {
    if ((a[0] as { app?: string } | null)?.app === 'agent-panel') throw new RangeError('Invalid string length')
    return real(...a)
  })
  const res = await app().request('/data/export?kinds=tasks,uploads')
  assert.equal(res.status, 413)
  assert.match(((await res.json()) as { error: string }).error, /最多装 384\.0 MB/)
})

test('比最低升级起点还旧的备份：不导入，说清楚先用哪个版本转一道，现有的数据一个字节不动', async () => {
  const send = async (files: Record<string, unknown>, dataVersion?: number) => {
    const res = await app().request('/data/import', {
      method: 'POST',
      body: JSON.stringify({
        app: 'agent-panel',
        version: 1,
        exportedAt: '2026-01-01T00:00:00.000Z',
        ...(dataVersion !== undefined && { dataVersion }),
        kinds: ['tasks', 'projects', 'config'],
        files: b64(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, JSON.stringify(v)]))),
      }),
    })
    return { status: res.status, error: ((await res.json()) as { error?: string }).error ?? '' }
  }
  const task = { id: 'x', projectId: '', title: '旧', mode: 'chat', status: 'done', createdAt: '', updatedAt: '' }
  // 以前导出的备份不带数据版本：按「新格式里不可能出现」的痕迹认，每一条对应一个已经删掉的转换
  const old: Record<string, Record<string, unknown>> = {
    所有任务一个文件: { 'tasks/tasks.json': [task] },
    不分项目的布局: { 'tasks/items/x.json': task },
    整份重写的对话文件: { 'tasks/chats/x.json': task, 'tasks/chats/x.messages.json': [] },
    平铺的旧字段: { 'tasks/projects/p/x.json': { ...task, queue: ['排队的话'] } },
    子对话的旧字段: { 'tasks/chats/x.json': { ...task, autoAsk: true } },
    工作流的阶段: { 'config/workflows.json': [{ id: 'w', stages: [] }] },
    测试步骤的旧勾选: { 'projects/projects.json': [{ id: 'p', testSteps: [{ name: '单测', runInParent: true }] }] },
  }
  for (const [what, files] of Object.entries(old)) {
    const r = await send(files)
    assert.equal(r.status, 400, what)
    assert.match(r.error, /v0\.29\.150.*重新导出/s, what)
  }
  // 新导出的备份带着数据版本，直接比
  assert.equal((await send({ 'tasks/chats/x.json': task }, 12)).status, 400)
  assert.equal(read('tasks/keep.json'), 'old')
  assert.equal(read('projects/projects.json'), '[]')
  assert.ok(!has('backup'), '没有动过任何一类')

  // 不误拦：起点那一版及以后的、对话已经转成 JSONL 只是旧文件没挪走的
  const chat = { 'tasks/chats/x.json': task, 'tasks/chats/x.messages.json': [], 'tasks/chats/x.messages.jsonl': {} }
  assert.equal((await send(chat)).error, '')
  assert.equal((await send({ 'tasks/chats/x.json': task }, 13)).error, '')
})

test('导出的备份写着数据版本：以后的版本导入时不用猜', async () => {
  const res = await app().request('/data/export?kinds=tasks')
  assert.equal(((await res.json()) as { dataVersion?: number }).dataVersion, 999)
})
