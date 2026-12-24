/**
 * 跨过一次数据升级再退回：用真的迁移、真的整份备份、真的换程序文件，走接口一路做下来。
 * 「旧版本」是一个假包（server.mjs 里带着迁移的登记，和真的发布包一样认得出来），「现在的面板」就是这份代码
 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setLang } from '../../shared/i18n.ts'
import type { DataVersionState, ImportRecord } from '../../shared/data.ts'
import type { AppUpdateJob, LocalPackageInfo, RollbackInfo } from '../../shared/version.ts'

const root = mkdtempSync(path.join(tmpdir(), 'agent-panel-data-choice-'))
const DATA = path.join(root, 'data')
process.env.AGENT_PANEL_DATA = DATA
after(() => rmSync(root, { recursive: true, force: true }))

const { DATA_VERSION, MIGRATIONS, runMigrations } = await import('../migrations/index.ts')
const { readDataVersion } = await import('../migrations/version-file.ts')
const { packageDataVersion } = await import('./data-choice.ts')
const { dataVersion } = await import('../../scripts/lib/data-version.mjs')
const { updateApi } = await import('./index.ts')
const { dataApi } = await import('../data.ts')
const { CACHE_DIR } = await import('../store.ts')
const { UPLOADS_DIR, cleanupUploads } = await import('../uploads.ts')
const { restoreSnapshot } = await import('../backup/restore.ts')
const { listSnapshots } = await import('../backup/snapshot.ts')
const { lastSwap } = await import('../backup/import.ts')
setLang('zh')

// 旧格式用 allowRules 这一项（迁移 0023）：旧程序停在它之前，之后再加的迁移跟着一起跑
const OLD = MIGRATIONS.find((m) => m.name === 'task-grants')!.version - 1
// 按登记的数，不按编号差：几个分支各占一段编号，中间允许空号
const STEPS = MIGRATIONS.filter((m) => m.version > OLD).length
const json = (file: string) => JSON.parse(readFileSync(file, 'utf8'))
const write = (file: string, data: unknown) => {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data))
}
const chat = (id: string) => path.join(DATA, 'tasks', 'chats', `${id}.json`)
const says = (id: string) => path.join(DATA, 'tasks', 'chats', `${id}.messages.jsonl`)
const task = (id: string, extra: object = {}) => ({
  id,
  projectId: '',
  title: id,
  mode: 'chat',
  status: 'done',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  ...extra,
})

/** 只认得到第 reads 版数据的旧程序：不给 reads 就是认不出来的早期包 */
function program(dir: string, version: string, reads?: number, server = 'process.exit(0)') {
  mkdirSync(path.join(dir, 'dist'), { recursive: true })
  writeFileSync(path.join(dir, 'dist', 'index.html'), `<p>${version}</p>`)
  const known = reads
    ? `var a = {\n  version: ${reads - 1},\n  name: "before",\n  async run(ctx) {}\n}, b = {\n  version: ${reads},\n  name: "last-one",\n  run(ctx) {}\n};\n`
    : ''
  writeFileSync(path.join(dir, 'server.mjs'), `${known}${server}\n`)
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'agent-panel', version }))
}

/** 一份停在上一个数据版本的数据，和刚更新到现在这个面板的程序目录（留着上一个版本 1.0.0） */
async function upgraded(reads: number | undefined = OLD) {
  rmSync(DATA, { recursive: true, force: true })
  write(path.join(DATA, 'data-version.json'), { version: OLD, history: [] })
  write(path.join(DATA, 'settings.json'), { theme: 'old' })
  write(chat('before'), task('before', { allowRules: ['cmd:npm test'] }))
  write(says('before'), '{"id":"u","role":"user","text":"升级前的话","tools":[],"at":""}\n')
  const app = mkdtempSync(path.join(root, 'app-'))
  program(app, '2.0.0', DATA_VERSION)
  process.env.AGENT_PANEL_APP_DIR = app
  process.env.AGENT_PANEL_VERSION = '2.0.0'
  const previous = path.join(CACHE_DIR, 'updates', 'previous')
  program(previous, '1.0.0', reads)
  writeFileSync(path.join(previous, 'version.txt'), '1.0.0')
  const { ran } = await runMigrations({ log: () => {} })
  assert.equal(ran.length, STEPS, '真的升了一次数据版本')
  // 升级之后接着用：新开了一个对话，改了设置
  write(chat('after'), task('after', { grants: { rules: [] } }))
  write(path.join(DATA, 'settings.json'), { theme: 'new' })
  return app
}

function panel() {
  const order: string[] = []
  const { api: update } = updateApi({
    running: () => 0,
    restart: () => order.push('重启'),
    stopAll: async () => {},
    interrupted: () => [],
  })
  const data = dataApi({ running: () => 0, memory: (() => ({})) as never })
  /** 给了 body 就是 POST：对象按 JSON 发，Buffer 是安装包 */
  const ask = async <T>(api: typeof update | typeof data, url: string, body?: object) => {
    const raw = Buffer.isBuffer(body)
    const res = await api.request(
      url,
      body && {
        method: 'POST',
        headers: { 'content-type': raw ? 'application/octet-stream' : 'application/json' },
        body: raw ? new Uint8Array(body) : JSON.stringify(body),
      },
    )
    return { status: res.status, body: (await res.json()) as T & { error?: string; dir?: string } }
  }
  return {
    order,
    update: <T = object>(url: string, body?: object) => ask<T>(update, url, body),
    data: <T = object>(url: string, body?: object) => ask<T>(data, url, body),
  }
}
const page = (app: string) => readFileSync(path.join(app, 'dist', 'index.html'), 'utf8')

test('认出一个包能读第几版数据：先看 package.json，老包从 server.mjs 里的迁移登记认，都没有就不确定', async () => {
  const dir = mkdtempSync(path.join(root, 'pkg-'))
  program(dir, '1.0.0', 21)
  assert.equal(await packageDataVersion(dir), 21)
  write(path.join(dir, 'package.json'), { name: 'agent-panel', version: '1.0.0', dataVersion: 22 })
  assert.equal(await packageDataVersion(dir), 22)
  program(dir, '1.0.0')
  assert.equal(await packageDataVersion(dir), undefined)
  assert.equal(await packageDataVersion(path.join(root, 'nowhere')), undefined)
  // 出包时写进去的就是这份代码的数据版本
  assert.equal(dataVersion(path.resolve(import.meta.dirname, '../..')), DATA_VERSION)
})

test('退回上一个版本：先写明会看不到什么；没选怎么处理数据的不替用户决定', async () => {
  const app = await upgraded()
  const p = panel()
  const info = (await p.update<RollbackInfo>('/rollback')).body
  assert.equal(info.version, '1.0.0')
  assert.equal(info.data?.current, DATA_VERSION)
  assert.equal(info.data?.reads, OLD)
  assert.deepEqual(
    info.data?.lost,
    MIGRATIONS.slice(-STEPS)
      .reverse()
      .map((m) => m.older!()),
  )
  assert.equal(info.data?.backup?.dataVersion, OLD)
  assert.equal(info.data?.backup?.app, '2.0.0')
  const no = await p.update('/rollback', {})
  assert.equal(no.status, 409)
  assert.match(no.body.error!, /v1\.0\.0 读不全现在的数据/)
  assert.deepEqual([p.order, page(app)], [[], '<p>2.0.0</p>'], '程序没动')
  assert.ok(existsSync(chat('after')))
})

test('退回时连数据一起回到升级前：升级前的对话是旧格式；更新回来能把升级后的对话换回来', async () => {
  const app = await upgraded()
  const p = panel()
  // 升级之后往 Codex 装了一个技能；清过一次旧版本放在 ~/.agents/skills 的自带技能
  const installs = path.join(DATA, 'config', 'agent-installs.json')
  const moved = path.join(DATA, 'config', 'bundled-skills-moved.json')
  write(installs, [{ skill: 'demo' }])
  write(moved, { moved: ['openspec'], kept: [] })
  assert.equal((await p.update('/rollback', { data: 'restore' })).status, 200)
  assert.equal(page(app), '<p>1.0.0</p>')
  assert.deepEqual(json(chat('before')).allowRules, ['cmd:npm test'], '旧程序认得的样子')
  assert.match(readFileSync(says('before'), 'utf8'), /升级前的话/)
  assert.equal(json(path.join(DATA, 'settings.json')).theme, 'old')
  assert.ok(!existsSync(chat('after')), '升级之后新开的对话不在里面')
  assert.equal((await readDataVersion()).version, OLD)
  assert.equal(json(installs)[0].skill, 'demo', '装出去的还在 Codex 目录里，账本跟着这台电脑走')
  assert.ok(!existsSync(moved), '旧版本会把自带技能再放回去，更新回来要重新清一次')

  // 旧版本里又开了一个对话、又装了一个技能，然后更新回来：照常再升一次
  write(installs, [{ skill: 'demo' }, { skill: 'later' }])
  write(chat('between'), task('between', { allowRules: ['cmd:ls'] }))
  const { ran } = await runMigrations({ log: () => {} })
  assert.equal(ran.length, STEPS)
  assert.ok(json(chat('between')).grants, '旧版本里新开的对话也转换了')

  const kept = (await p.data<{ items: ImportRecord[] }>('/imports')).body.items
  assert.deepEqual(
    kept.map((i) => [i.why, i.state]),
    [['rollback', 'kept']],
  )
  const back = await p.data('/imports/restore', { dir: kept[0].dir })
  assert.equal(back.status, 200, back.body.error)
  assert.ok(existsSync(chat('after')), '升级之后的对话找回来了')
  assert.equal(json(path.join(DATA, 'settings.json')).theme, 'new')
  assert.equal((await readDataVersion()).version, DATA_VERSION)
  assert.equal(json(installs).length, 2, '换回来的那份里的账本是旧的，不用它')
  const now = (await p.data<{ items: ImportRecord[] }>('/imports')).body.items
  assert.deepEqual(
    now.map((i) => i.why),
    ['back'],
    '换回来的那份不再留第二遍，换下来的这份留着',
  )
  assert.ok(existsSync(path.join(now[0].dir, 'tasks', 'chats', 'between.json')))
})

test('只换程序：数据原地不动；旧版本写的旧格式，更新回来时会补着转换', async () => {
  const app = await upgraded()
  const p = panel()
  assert.equal((await p.update('/rollback', { data: 'keep' })).status, 200)
  assert.equal(page(app), '<p>1.0.0</p>')
  assert.ok(existsSync(chat('after')))
  assert.equal((await readDataVersion()).version, DATA_VERSION)
  // 旧程序写的还是旧格式；以前数据版本没变，更新回来就再也没人转换它
  write(chat('between'), task('between', { allowRules: ['cmd:ls'] }))
  assert.equal((await runMigrations({ log: () => {} })).ran.length, STEPS)
  assert.equal(json(chat('between')).grants.rules[0].rule, 'cmd:ls')
  assert.equal((await runMigrations({ log: () => {} })).ran.length, 0, '只补一次')
})

test('只换程序、旧版本里写了旧格式，又在旧版本里还原了备份：更新回来换回那份时，旧格式照样转换', async () => {
  await upgraded()
  const p = panel()
  assert.equal((await p.update('/rollback', { data: 'keep' })).status, 200)
  write(chat('between'), task('between', { allowRules: ['cmd:ls'] }))
  // 旧版本页面顶部的「还原备份」：对它来说备份就是当前版本，和 rollback 一样不用迁移
  await restoreSnapshot((await listSnapshots())[0].id, 'rollback')
  await runMigrations({ log: () => {} })
  const [kept] = (await p.data<{ items: ImportRecord[] }>('/imports')).body.items
  const back = await p.data('/imports/restore', { dir: kept.dir })
  assert.equal(back.status, 200, back.body.error)
  assert.equal(json(chat('between')).grants?.rules[0].rule, 'cmd:ls')
  assert.equal((await readDataVersion()).olderWriter, undefined)
})

/** 一张传上来的图，days 天前传的 */
function upload(id: string, days: number) {
  const file = path.join(UPLOADS_DIR, id, 'shot.png')
  write(file, id)
  const at = new Date(Date.now() - days * 86_400_000)
  utimesSync(path.dirname(file), at, at)
  return file
}

test('升级后的对话里的图跟着一起另存：旧程序启动时会清没人用的附件，换回来时图还在', async () => {
  await upgraded()
  // 备份是 10 天前升级时留的，之后聊了几天
  const [snap] = await listSnapshots()
  write(path.join(snap.dir, 'snapshot.json'), {
    ...json(path.join(snap.dir, 'snapshot.json')),
    at: new Date(Date.now() - 10 * 86_400_000).toISOString(),
  })
  const before = upload('before-img', 20)
  const later = upload('after-img', 5)
  const p = panel()
  assert.equal((await p.update('/rollback', { data: 'restore' })).status, 200)
  assert.ok(existsSync(before), '升级前的对话还在用的不动')
  // 旧程序启动时的清理：只认得它看得到的对话，也不知道有另存的数据
  await cleanupUploads(new Set([path.dirname(before)]))
  await runMigrations({ log: () => {} })
  const [kept] = (await p.data<{ items: ImportRecord[] }>('/imports')).body.items
  assert.equal((await p.data('/imports/restore', { dir: kept.dir })).status, 200)
  assert.equal(readFileSync(later, 'utf8'), 'after-img')
  assert.ok(existsSync(before))
})

test('留着换下来的数据时，启动时的附件清理不删换下来之前传的：那份里的对话还可能在用', async () => {
  await upgraded()
  const image = upload('kept-img', 5)
  const stray = upload('stray-img', 5)
  await cleanupUploads(new Set([path.dirname(image)]), { keepBefore: await lastSwap() })
  assert.ok(existsSync(image) && !existsSync(stray), '没换过数据的照常清')
  const p = panel()
  const [snap] = await listSnapshots()
  assert.equal((await p.data('/restore', { id: snap.id })).status, 200)
  await cleanupUploads(new Set(), { keepBefore: await lastSwap() })
  assert.ok(existsSync(image))
})

test('备份被删掉了：写明原因，不给连数据一起换的选项', async () => {
  await upgraded()
  for (const n of readdirSync(path.join(DATA, 'backup')))
    if (n.startsWith('data-v')) rmSync(path.join(DATA, 'backup', n), { recursive: true })
  const p = panel()
  const gap = (await p.update<RollbackInfo>('/rollback')).body.data!
  assert.equal(gap.backup, undefined)
  assert.match(gap.noBackup!, /升级前的备份已经不在了/)
  const no = await p.update('/rollback', { data: 'restore' })
  assert.equal(no.status, 500)
  assert.match(no.body.error!, /退回失败：升级前的备份已经不在了/)
  assert.ok(existsSync(chat('after')))
})

test('认不出能读第几版的早期包：说不确定，不拦', async () => {
  const app = await upgraded(0)
  const p = panel()
  const info = (await p.update<RollbackInfo>('/rollback')).body
  assert.deepEqual([info.data?.reads, info.data?.lost, info.data?.backup], [undefined, [], undefined])
  assert.equal((await p.update('/rollback', {})).status, 200)
  assert.equal(page(app), '<p>1.0.0</p>')
})

const settled = async (p: ReturnType<typeof panel>, id: string) => {
  for (;;) {
    const j = (await p.update<AppUpdateJob>(`/install/${id}`)).body
    if (j.status !== 'running') return j
    await new Promise((r) => setTimeout(r, 30))
  }
}
/** 按发布的样子打一个包 */
function archive(version: string, reads: number, server?: string) {
  const work = mkdtempSync(path.join(root, 'tar-'))
  const suffix = process.platform === 'darwin' ? '-mac' : process.platform === 'win32' ? '' : '-linux'
  const top = `agent-panel-${version}${suffix}`
  program(path.join(work, top), version, reads, server)
  execFileSync('tar', ['-czf', `${top}.tar.gz`, top], { cwd: work })
  return { name: `${top}.tar.gz`, body: readFileSync(path.join(work, `${top}.tar.gz`)) }
}

test('装一个更旧的本地安装包：同样先问；新装的程序起不来时，程序和数据都换回来', { timeout: 60_000 }, async () => {
  const app = await upgraded()
  const p = panel()
  const info = (await p.update<LocalPackageInfo>('/local-package', archive('0.9.0', OLD, 'process.exit(1)').body)).body
  assert.equal(info.data?.reads, OLD)
  assert.ok(info.data?.backup)
  assert.equal((await p.update(`/local-package/${info.id}/install`, {})).status, 409, '没选过不装')
  const job = (await p.update<AppUpdateJob>(`/local-package/${info.id}/install`, { data: 'restore' })).body
  const done = await settled(p, job.id)
  assert.equal(done.status, 'failed')
  assert.match(done.error!, /已经退回原来的版本/)
  assert.equal(page(app), '<p>2.0.0</p>')
  assert.ok(existsSync(chat('after')), '数据也换回来了')
  assert.equal((await readDataVersion()).version, DATA_VERSION)
  assert.deepEqual((await p.data<{ items: ImportRecord[] }>('/imports')).body.items, [])
  // 选「只换程序」也一样：旧程序没用上这份数据，下次启动不该把迁移再跑一遍
  const info2 = (await p.update<LocalPackageInfo>('/local-package', archive('0.9.0', OLD, 'process.exit(1)').body)).body
  const job2 = (await p.update<AppUpdateJob>(`/local-package/${info2.id}/install`, { data: 'keep' })).body
  assert.equal((await settled(p, job2.id)).status, 'failed')
  assert.equal((await readDataVersion()).olderWriter, undefined)
})

test(
  '从「最近的版本」装更旧的：下载解开后发现读不全就停下来问，确认了接着装，不用再下一遍',
  { timeout: 60_000 },
  async () => {
    const app = await upgraded()
    const pkg = archive('0.9.0', OLD)
    let downloads = 0
    const server = http.createServer((req, res) => {
      if (req.url?.startsWith('/releases')) {
        const asset = (name: string) => ({ name, browser_download_url: `${base}/dl/${name}`, size: pkg.body.length })
        res.setHeader('content-type', 'application/json')
        return res.end(JSON.stringify([{ tag_name: 'v0.9.0', assets: [asset(pkg.name), asset('SHA256SUMS')] }]))
      }
      if (req.url?.endsWith('SHA256SUMS'))
        return res.end(`${createHash('sha256').update(pkg.body).digest('hex')}  ${pkg.name}\n`)
      // 带 Range 的是先探一下通不通，不算下载
      if (!req.headers.range) downloads++
      res.end(pkg.body)
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
    process.env.AGENT_PANEL_RELEASES_URL = `${base}/releases`
    try {
      const p = panel()
      const job = (await p.update<AppUpdateJob>('/install', { tag: 'v0.9.0' })).body
      const asked = await settled(p, job.id)
      assert.equal(asked.status, 'confirm', asked.error)
      assert.deepEqual([asked.pkg?.version, asked.pkg?.data?.reads], ['0.9.0', OLD])
      assert.equal(page(app), '<p>2.0.0</p>', '问之前什么都没换')
      const again = (await p.update<{ job: AppUpdateJob }>('/install-current')).body
      assert.equal(again.job.id, job.id, '刷新页面后接着问')
      const go = (await p.update<AppUpdateJob>(`/local-package/${asked.pkg!.id}/install`, { data: 'keep' })).body
      assert.equal((await settled(p, go.id)).status, 'done')
      assert.equal(page(app), '<p>0.9.0</p>')
      assert.ok(existsSync(chat('after')))
      assert.equal(downloads, 1)
      assert.equal((await p.update('/install-current')).body, null)
      // 清理在标成 done 之后才做，等它一下
      const left = () => readdirSync(path.join(CACHE_DIR, 'updates')).filter((n) => n.startsWith('update-'))
      for (let i = 0; left().length && i < 100; i++) await new Promise((r) => setTimeout(r, 20))
      assert.deepEqual(left(), [], '解开的包清掉了')
    } finally {
      delete process.env.AGENT_PANEL_RELEASES_URL
      server.close()
    }
  },
)

test('数据比面板新：接口说得出是哪个版本写的、缺什么；还原备份后对话都在，页面不再提示', async () => {
  await upgraded()
  // 用下一版的面板升级过一次：在真的迁移后面再接一个，走同一套整份备份
  const next = {
    version: DATA_VERSION + 1,
    name: 'next',
    older: () => '下一版才有的东西',
    async run() {},
  }
  process.env.AGENT_PANEL_VERSION = '3.0.0'
  await runMigrations({ migrations: [...MIGRATIONS, next], log: () => {} })
  write(chat('newer'), task('newer'))
  process.env.AGENT_PANEL_VERSION = '2.0.0'
  // 退回来启动：什么都不迁
  assert.equal((await runMigrations({ log: () => {} })).newer, true)
  const p = panel()
  const v = (await p.data<DataVersionState>('/version')).body
  assert.deepEqual([v.version, v.program, v.newer?.app], [DATA_VERSION + 1, DATA_VERSION, '3.0.0'])
  assert.deepEqual(v.newer?.lost, ['下一版才有的东西'], '这个面板不认识那次升级，用数据里带的说明')
  const res = await p.data('/restore', { id: v.newer!.backup!.id })
  assert.equal(res.status, 200, res.body.error)
  assert.ok(existsSync(chat('before')) && existsSync(chat('after')))
  assert.ok(!existsSync(chat('newer')))
  assert.equal((await p.data<DataVersionState>('/version')).body.newer, undefined)
  // 换下来的那份是更新版本写的：这个面板读不了，说清先更新，不硬换
  const kept = (await p.data<{ items: ImportRecord[] }>('/imports')).body.items
  const no = await p.data('/imports/restore', { dir: kept[0].dir })
  assert.equal(no.status, 409)
  assert.match(no.body.error!, /先把面板更新回去/)
})
