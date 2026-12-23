/** 用假的 bdpan（scripts/fake-cli/fake-bdpan.mjs）把授权、转存、下载、取消、重试走一遍 */
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { setLang } from '../../../shared/i18n.ts'
import type { PanFile, PanJob, PanOverview } from '../../../shared/tools/baidu-pan/schema.ts'

const root = await mkdtemp(path.join(os.tmpdir(), 'baidu-pan-'))
const fake = path.join(root, 'fake')
const out = path.join(root, 'out')
Object.assign(process.env, {
  AGENT_PANEL_DATA: path.join(root, 'data'),
  // 装好的 bdpan 在 ~/.local/bin：用户目录换到临时目录，免得碰到本机真的 bdpan
  HOME: path.join(root, 'home'),
  AGENT_PANEL_BDPAN_WAIT_MS: '2000',
  FAKE_BDPAN_DIR: fake,
  FAKE_BDPAN_DELAY: '300',
  FAKE_BDPAN_BPS: '80000000',
})
const { baiduPanApi } = await import('./routes.ts')
const { localName, pickOutput } = await import('./download.ts')
const { listJobs, stopJobsForRestart } = await import('../../jobs/registry.ts')
setLang('zh') // 断言对的是中文原文；服务端模块加载时会按系统语言设一次，所以放在引入之后
const app = baiduPanApi()

async function call(method: string, url: string, body?: unknown) {
  const r = await app.request(`/tools/baidu-pan${url}`, {
    method,
    ...(body ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}),
  })
  return { status: r.status, data: (await r.json()) as PanOverview & { error: string; items: PanFile[] } }
}
const LINK = 'https://pan.baidu.com/s/1DemoShare'
const jobs = async () => (await call('GET', '')).data.jobs
async function until(id: string, ok: (j: PanJob) => boolean) {
  for (let i = 0; i < 200; i++) {
    const j = (await jobs()).find((x) => x.id === id)
    if (j && ok(j)) return j
    await sleep(60)
  }
  throw new Error(`等不到：${JSON.stringify((await jobs()).find((x) => x.id === id))}`)
}
const start = async (body: object) => {
  const r = await call('POST', '/jobs', { dir: out, ...body })
  assert.equal(r.status, 200, r.data.error)
  return r.data.jobs[0]!.id
}
const callsOf = async (word: string) =>
  (await readFile(path.join(fake, 'calls.log'), 'utf8')).split('\n').filter((l) => l.startsWith(`["${word}"`))

before(async () => {
  await mkdir(fake, { recursive: true })
  await mkdir(path.join(root, 'home'), { recursive: true })
})
after(() => rm(root, { recursive: true, force: true }))

const FAKE = path.resolve('scripts/fake-cli/fake-bdpan.mjs')
/** 假安装器：和真的一样是一个可执行文件，跑完把命令行放进 ~/.local/bin */
const INSTALLER = `#!/bin/sh
[ "$1" = "--yes" ] || exit 9
mkdir -p "$HOME/.local/bin" && ln -s '${FAKE}' "$HOME/.local/bin/bdpan" && echo installed
`

test(
  '安装：校验值不对不运行；对了才跑安装器，按目录找到装好的命令行',
  { skip: process.platform === 'win32' },
  async () => {
    const srv = createServer((_, res) => res.end(INSTALLER)).listen(0, '127.0.0.1')
    await new Promise((ok) => srv.once('listening', ok))
    const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/bdpan-installer`
    const install = async () => {
      await call('POST', '/install', {})
      for (let i = 0; i < 100; i++) {
        const { cli } = (await call('GET', '')).data
        if (!cli.installing) return cli
        await sleep(50)
      }
      throw new Error('安装没有结束')
    }
    try {
      assert.equal((await call('GET', '')).data.cli.installed, false)
      process.env.AGENT_PANEL_BDPAN_INSTALLER = `${url} ${'0'.repeat(64)}`
      const bad = await install()
      assert.equal(bad.installed, false)
      assert.match(bad.error, /校验不通过/)
      process.env.AGENT_PANEL_BDPAN_INSTALLER = `${url} ${createHash('sha256').update(INSTALLER).digest('hex')}`
      const ok = await install()
      assert.equal(ok.error, '')
      assert.equal(ok.version, '3.9.0')
      assert.equal(ok.path, path.join(root, 'home/.local/bin/bdpan'))
    } finally {
      srv.close()
    }
  },
)

test('授权：没确认不发起；先给网页地址，用户同意后再点一次才登录', { skip: process.platform === 'win32' }, async () => {
  assert.equal((await call('POST', '/login', {})).status, 400)
  const first = (await call('POST', '/login', { confirmed: true })).data.account
  assert.equal(first.state, 'pending')
  assert.match(first.authUrl, /^https:\/\/openapi\.baidu\.com\//)
  const early = (await call('POST', '/login', { confirmed: true })).data.account
  assert.equal(early.state, 'pending')
  assert.match(early.message, /还没查到/)
  await writeFile(path.join(fake, 'granted'), '')
  const on = (await call('POST', '/login', { confirmed: true })).data.account
  assert.equal(on.state, 'in')
  assert.equal(on.vip, 'normal')
  assert.equal(on.quota?.total, 2_199_023_255_552)
})

test('分享：提取码不对、失效各有说明；列出内容', { skip: process.platform === 'win32' }, async () => {
  assert.match((await call('POST', '/share', { link: LINK })).data.error, /提取码/)
  assert.match((await call('POST', '/share', { link: `${LINK.replace('Demo', 'Gone')}?pwd=demo` })).data.error, /失效/)
  const list = (await call('POST', '/share', { link: LINK, pwd: 'demo' })).data.items
  assert.deepEqual(
    list.map((f) => [f.name, f.isDir]),
    [
      ['虚幻引擎资料', true],
      ['示例视频.mp4', false],
      ['说明.txt', false],
    ],
  )
  assert.equal(list[2]!.fsid, '1000000000000000007')
})

test('下载：挑几项异步转存、文件夹连子目录一起下，临时目录清掉', { skip: process.platform === 'win32' }, async () => {
  const items = (await call('POST', '/share', { link: LINK, pwd: 'demo' })).data.items
  const id = await start({ link: LINK, pwd: 'demo', files: [items[0], items[2]] })
  const j = await until(id, (x) => x.status === 'done' || x.status === 'failed')
  assert.equal(j.status, 'done', j.error ?? '')
  assert.equal(j.received, 4_200_000 + 5_100_000 + 8_000_000 + 1_200)
  assert.equal(j.total, j.received)
  assert.deepEqual((await readdir(out)).sort(), ['虚幻引擎资料', '说明.txt'].sort())
  assert.equal((await stat(path.join(out, '虚幻引擎资料/示例工程/Demo.zip'))).size, 8_000_000)
  // 同名的再下一次：加序号，不盖掉原来的
  const again = await start({ link: LINK, pwd: 'demo', files: [items[2]] })
  assert.deepEqual((await until(again, (x) => x.status === 'done')).outputs, [path.join(out, '说明 (1).txt')])
})

test('下得不完整算失败；重试不再转存一次', { skip: process.platform === 'win32' }, async () => {
  const items = (await call('POST', '/share', { link: LINK, pwd: 'demo' })).data.items
  await writeFile(path.join(fake, 'truncate'), '')
  const id = await start({ link: LINK, pwd: 'demo', files: [items[1]] })
  const bad = await until(id, (x) => x.status === 'failed')
  assert.match(bad.error ?? '', /不完整/)
  assert.ok(!existsSync(path.join(out, '示例视频.mp4')))
  const before = (await callsOf('transfer')).length
  await call('POST', `/jobs/${id}/retry`, {})
  const ok = await until(id, (x) => x.status === 'done' || (x.status === 'failed' && !!x.endedAt))
  assert.equal(ok.status, 'done', ok.error ?? '')
  assert.equal((await callsOf('transfer')).length, before)
})

test(
  '一次只跑一个；取消停掉并清临时目录；夜里的任务等着，可以改成现在下',
  {
    skip: process.platform === 'win32',
  },
  async () => {
    process.env.FAKE_BDPAN_BPS = '4000000'
    const items = (await call('POST', '/share', { link: LINK, pwd: 'demo' })).data.items
    const a = await start({ link: LINK, pwd: 'demo', all: true, files: items })
    const b = await start({ link: LINK, pwd: 'demo', files: [items[2]] })
    await until(a, (x) => x.status === 'downloading' && x.received > 0)
    assert.equal((await jobs()).find((x) => x.id === b)!.status, 'waiting')
    await call('POST', `/jobs/${a}/cancel`, {})
    await until(a, (x) => x.status === 'cancelled')
    await until(b, (x) => x.status === 'done')
    assert.deepEqual(
      (await readdir(out)).filter((f) => f.startsWith('.bdpan')),
      [],
    )
    // 把时段挪到离现在 6 小时以后，夜里的任务就该等着
    const h = (n: number) => `${String((new Date().getHours() + n) % 24).padStart(2, '0')}:00`
    await call('PUT', '/settings', { dir: '', night: { from: h(6), to: h(8) } })
    const n = await start({ link: LINK, pwd: 'demo', files: [items[2]], when: 'night' })
    await sleep(300)
    assert.equal((await jobs()).find((x) => x.id === n)!.status, 'waiting')
    await call('POST', `/jobs/${n}/now`, {})
    await until(n, (x) => x.status === 'done')
  },
)

test(
  '交给百度客户端：只转存、给打开地址，不下到本机；百度忙时排着等',
  {
    skip: process.platform === 'win32',
  },
  async () => {
    const items = (await call('POST', '/share', { link: LINK, pwd: 'demo' })).data.items
    const id = await start({ link: LINK, pwd: 'demo', files: [items[2]], via: 'client' })
    const j = await until(id, (x) => x.status === 'done')
    assert.match(j.openUrl ?? '', /^https:\/\/pan\.baidu\.com\//)
    assert.deepEqual(j.outputs, [])
    const busy = await start({ link: `${LINK.replace('Demo', 'Busy')}?pwd=demo`, files: [items[2]] })
    const w = await until(busy, (x) => !!x.notBefore)
    assert.equal(w.status, 'waiting')
    assert.match(w.error ?? '', /5 分钟/)
    // 清空记录只清结束了的，还在排的留着
    await call('POST', '/clear', {})
    assert.deepEqual(
      (await jobs()).map((x) => x.id),
      [busy],
    )
    await call('DELETE', `/jobs/${busy}`)
    assert.ok(!(await jobs()).some((x) => x.id === busy))
  },
)

test('用着用着授权失效：任务退回排队，重新授权后接着下', { skip: process.platform === 'win32' }, async () => {
  const items = (await call('POST', '/share', { link: LINK, pwd: 'demo' })).data.items
  const st = path.join(fake, 'state.json')
  await writeFile(st, JSON.stringify({ ...JSON.parse(await readFile(st, 'utf8')), on: false }))
  await rm(path.join(fake, 'granted'), { force: true })
  const id = await start({ link: LINK, pwd: 'demo', files: [items[2]] })
  await until(id, (x) => x.status === 'waiting' && /授权/.test(x.error ?? ''))
  assert.equal((await call('GET', '')).data.account.state, 'out')
  await writeFile(path.join(fake, 'granted'), '')
  await call('POST', '/login', { confirmed: true })
  await until(id, (x) => x.status === 'done')
})

test('本机文件名去掉 Windows 不许的字符；命令行多套一层同名目录时认得出来', async () => {
  assert.equal(localName('a:b?.txt'), 'a_b_.txt')
  assert.equal(localName('结尾有点. '), '结尾有点__')
  const d = path.join(root, 'nest')
  await mkdir(path.join(d, '资料', '资料'), { recursive: true })
  assert.equal(await pickOutput(d, '资料', true, ['a.txt']), path.join(d, '资料', '资料'))
  assert.equal(await pickOutput(d, '资料', true, ['资料']), path.join(d, '资料'))
})

// 放最后：叫停以后整队要歇一阵才开新的
test('面板要重启：正在下的放回队里、不算取消，重启后接着排', { skip: process.platform === 'win32' }, async () => {
  process.env.FAKE_BDPAN_BPS = '4000000'
  const items = (await call('POST', '/share', { link: LINK, pwd: 'demo' })).data.items
  const id = await start({ link: LINK, pwd: 'demo', all: true, files: items })
  await until(id, (x) => x.status === 'downloading' && x.received > 0)
  const bg = listJobs().at(-1)!
  assert.deepEqual([bg.tool, bg.status], ['baidu-pan', 'running'])
  await stopJobsForRestart()
  await sleep(300)
  const j = (await jobs()).find((x) => x.id === id)!
  assert.deepEqual([j.status, j.error, j.endedAt], ['waiting', undefined, undefined])
  assert.equal(bg.status, 'canceled')
  const saved = JSON.parse(await readFile(path.join(root, 'data/baidu-pan/state.json'), 'utf8')) as { jobs: PanJob[] }
  assert.equal(saved.jobs.find((x) => x.id === id)?.status, 'waiting')
})
