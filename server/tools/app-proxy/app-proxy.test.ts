/**
 * 「程序走代理」服务端里不用真内核就能测的部分。开关、断线、换线路有没有漏连，由界面分片 17-app-proxy 用真内核核对；
 * Windows 上的接管和防火墙兜底由 .github/workflows/app-proxy-windows.yml 真装一遍核对
 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { setLang } from '../../../shared/i18n.ts'
import type { AppProxyOverview } from '../../../shared/tools/app-proxy/schema.ts'

const root = await mkdtemp(path.join(os.tmpdir(), 'app-proxy-'))
const fakeApps = path.join(root, 'apps.json')
/** 假装本机装了、跑着哪些程序；gone 是文件已经不在的 */
const setApps = (o: { running?: { exe: string }[]; gone?: string[] } = {}) =>
  writeFile(fakeApps, JSON.stringify({ installed: {}, running: [], ...o }))
await setApps()
Object.assign(process.env, {
  AGENT_PANEL_DATA: path.join(root, 'data'),
  AGENT_PANEL_APP_CAPTURE: 'fake-installed',
  // 不存在的内核：下载不了，也起不来
  AGENT_PANEL_MIHOMO: path.join(root, 'no-kernel'),
  AGENT_PANEL_FAKE_APPS: fakeApps,
})
const { appProxyApi } = await import('./routes.ts')
const { capturedCliEnv, nativeInPackage } = await import('./apps.ts')
const { currentExe, lookFiles } = await import('./files.ts')
const { guardErrorText, parseGuardStatus, setupErrorText } = await import('./capture/windows.ts')
const { logMessage } = await import('./kernel-process.ts')
const { parseUsage, subTitle } = await import('./subscription.ts')
const { stopKernel } = await import('./kernel.ts')
const { listJobs } = await import('../../jobs/registry.ts')
setLang('zh') // 断言对的是中文原文；服务端模块加载时会按系统语言设一次，所以放在引入之后
const app = appProxyApi()

after(async () => {
  await stopKernel()
  await rm(root, { recursive: true, force: true })
})

async function call(method: string, url: string, body?: unknown) {
  const r = await app.request(`/tools/app-proxy${url}`, {
    method,
    ...(body ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}),
  })
  return { status: r.status, data: (await r.json()) as AppProxyOverview & { error: string } }
}
const add = (items: object[], via = '') => call('POST', '/programs', { items, via })
const STATIC = {
  host: '203.0.113.9',
  port: 443,
  user: 'u',
  password: 'very-hidden',
  through: '',
  exit: true,
  programs: [],
}

test('没有代理、内核没起来时，加进名单的程序都算不能联网', async () => {
  const a = await add([{ name: 'Codex', exe: 'C:\\x\\codex.exe', cli: 'codex' }])
  assert.equal(a.status, 200, a.data.error)
  const p = a.data.config.programs[0]!
  assert.equal(a.data.programs[p.id]?.state, 'none')
  const s = await call('POST', '/statics', STATIC)
  assert.equal(s.status, 200, s.data.error)
  assert.deepEqual([s.data.programs[p.id]?.state, s.data.programs[p.id]?.why], ['core', '代理内核还没下载'])
})

test('密码不进配置文件，也不回给页面', async () => {
  const o = await call('GET', '')
  assert.ok(!JSON.stringify(o.data).includes('very-hidden'))
  const file = await readFile(path.join(root, 'data', 'app-proxy', 'config.json'), 'utf8')
  assert.ok(file.includes('203.0.113.9') && !file.includes('very-hidden'))
})

test('同一个程序不加两次；面板自己的 node 不许加', async () => {
  assert.match((await add([{ name: 'x', exe: 'c:/X/codex.exe', cli: '' }])).data.error, /已经在名单里/)
  assert.match((await add([{ name: 'node', exe: process.execPath, cli: '' }])).data.error, /面板自己/)
  const two = await add([
    { name: 'A', exe: 'C:\\a.exe', cli: '' },
    { name: 'A', exe: 'c:/A.exe', cli: '' },
  ])
  const ports = two.data.config.programs.map((p) => p.port)
  assert.equal(ports.length, 2)
  assert.equal(new Set(ports).size, 2)
})

test('面板启动名单里的 Agent 时去掉它自带的代理设置，不在名单里的不动', async () => {
  assert.deepEqual(capturedCliEnv('claude-code'), [])
  const env = Object.fromEntries(capturedCliEnv('codex').map((e) => [e.key, e.value]))
  assert.deepEqual([env.HTTPS_PROXY, env.ALL_PROXY, env.NO_PROXY], ['', '', '*'])
})

test('删掉代理：走它的程序断着网，不悄悄换到别的代理', async () => {
  const o = (await call('POST', '/statics', { ...STATIC, name: '第二个', exit: false })).data
  const [first, second] = o.config.proxies
  assert.equal(o.config.exit, first!.id)
  const after = (await call('DELETE', `/proxies/${first!.id}`)).data
  assert.deepEqual([after.config.proxies.map((p) => p.id), after.config.exit], [[second!.id], ''])
  for (const p of after.config.programs) assert.equal(after.programs[p.id]?.state, 'none')
})

test('加静态 IP 时点名让谁走它：只改这几个，不动统一出口；重名的带上地址', async () => {
  const before = (await call('GET', '')).data.config
  const [a, b] = before.programs
  const o = (
    await call('POST', '/statics', { ...STATIC, name: '第二个', host: '203.0.113.10', exit: false, programs: [a!.id] })
  ).data
  const added = o.config.proxies.at(-1)!
  assert.equal(added.name, '第二个 · 203.0.113.10')
  assert.deepEqual(
    o.config.programs.map((p) => p.via),
    [added.id, b!.via],
  )
  assert.equal(o.config.exit, before.exit || added.id)
})

test('换程序文件：换成的要在、不能和名单里别的重复', async () => {
  const [a, b] = (await call('GET', '')).data.config.programs
  await setApps({ gone: ['C:\\没有.exe'] })
  const to = (exe: string) => call('PUT', `/programs/${a!.id}`, { exe })
  assert.match((await to('C:\\没有.exe')).data.error, /找不到/)
  assert.match((await to(b!.exe)).data.error, /已经在名单里/)
  const o = (await to('"D:\\new\\codex.exe"')).data
  const now = o.config.programs[0]!
  assert.deepEqual([now.id, now.exe, now.port], [a!.id, 'D:\\new\\codex.exe', a!.port])
})

test('同名没管到的、文件不在的都报出来；说了不用管就不再列', async () => {
  const a = (await call('GET', '')).data.config.programs[0]!
  await setApps({ running: [{ exe: 'E:\\other\\codex.exe' }] })
  await lookFiles()
  const files = async () => (await call('GET', '')).data.files
  assert.deepEqual(
    (await files())[a.id]?.strays.map((x) => x.exe),
    ['E:\\other\\codex.exe'],
  )
  await call('POST', '/ignore', { exes: ['E:\\other\\codex.exe'] })
  assert.deepEqual(await files(), {})
  await setApps({ gone: [a.exe] })
  await lookFiles()
  assert.equal((await files())[a.id]?.missing, true)
  await setApps()
  await lookFiles()
})

test('清空最近发生的事：只清这一项的', async () => {
  const o = (await call('GET', '')).data
  const [a, b] = o.config.programs
  const count = (x: typeof o, id: string) => x.events.filter((e) => e.of.includes(id)).length
  assert.ok(count(o, a!.id) && count(o, b!.id))
  const after = (await call('POST', '/clear', { id: a!.id, what: 'events' })).data
  assert.deepEqual([count(after, a!.id), count(after, b!.id)], [0, count(o, b!.id)])
})

test('程序更新后换了文件夹：按版本号和校验值两层去找，有几份要最新的', async () => {
  const put = async (dir: string, at: number) => {
    const file = path.join(root, 'cc', dir, 'claude.exe')
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, '')
    await utimes(file, at, at)
    return file
  }
  const old = path.join(root, 'cc/2.1.354/3c0bcad9fa80/claude.exe')
  await setApps({ gone: [old] })
  assert.equal(currentExe(old), '')
  await put('2.1.355/aaaabbbbcccc', 1000)
  const latest = await put('2.1.360/a81f00c2be17', 2000)
  // 少一层的不算：接管组件的 * 也只管一层
  await put('2.1.361', 3000)
  assert.equal(currentExe(old), latest)
  await setApps()
})

test('移出名单后不再算在里面，配置里也没有了', async () => {
  const before = (await call('GET', '')).data.config.programs
  const o = (await call('DELETE', `/programs/${before[0]!.id}`)).data
  assert.equal(o.config.programs.length, before.length - 1)
  assert.equal(o.programs[before[0]!.id], undefined)
  assert.deepEqual(capturedCliEnv('codex'), [])
})

test('订阅取不到：说清原因、不带口令，不留半个代理', async () => {
  const s = createServer((_q, r) => {
    r.statusCode = 403
    r.end('no')
  })
  await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok))
  const port = (s.address() as AddressInfo).port
  const n = (await call('GET', '')).data.config.proxies.length
  const denied = await call('POST', '/subs', { url: `http://127.0.0.1:${port}/sub?token=abcdef`, name: '' })
  s.close()
  assert.equal(denied.status, 400)
  assert.match(denied.data.error, /HTTP 403/)
  const refused = await call('POST', '/subs', { url: `http://127.0.0.1:${port}/sub?token=abcdef`, name: '' })
  assert.equal(refused.status, 400)
  for (const e of [denied, refused]) assert.ok(!e.data.error.includes('abcdef'), e.data.error)
  assert.match((await call('POST', '/subs', { url: 'ftp://a.example/x', name: '' })).data.error, /http/)
  assert.equal((await call('GET', '')).data.config.proxies.length, n)
})

test('订阅的用量和名字', () => {
  assert.deepEqual(parseUsage('upload=1; download=2; total=30; expire=1700000000'), {
    used: 3,
    total: 30,
    expire: 1_700_000_000_000,
  })
  assert.equal(parseUsage(null), null)
  assert.equal(parseUsage('nothing'), null)
  assert.equal(subTitle(`base64:${Buffer.from('我的机场').toString('base64')}`, null), '我的机场')
  assert.equal(subTitle(null, `attachment; filename*=UTF-8''${encodeURIComponent('机场.yaml')}`), '机场')
  assert.equal(subTitle(null, 'attachment; filename="abc.yml"'), 'abc')
  assert.equal(subTitle(null, null), '')
})

test('npm 装的 CLI：找到包里真正联网的 exe，纯 Node 的找不到', async () => {
  const npm = path.join(root, 'npm')
  const dir = path.join(npm, 'node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x/codex')
  await mkdir(dir, { recursive: true })
  await writeFile(path.join(dir, 'codex.exe'), '')
  const codex = { command: 'codex', npmPackage: '@openai/codex' }
  assert.equal(nativeInPackage(npm, codex, 'x64'), path.join(dir, 'codex.exe'))
  assert.equal(nativeInPackage(npm, { command: 'other', npmPackage: '@a/other' }, 'x64'), '')
})

test('兜底服务的状态和安装报错换成能看懂的话', () => {
  assert.deepEqual(parseGuardStatus('state=running\r\nrev=abc\r\nerror=\r\n'), {
    state: 'running',
    rev: 'abc',
    error: '',
  })
  assert.match(guardErrorText('ProxiFyre stopped right after start: 1'), /重启电脑/)
  assert.match(guardErrorText('WFP FwpmFilterAdd0 0x5'), /系统防火墙规则没写进去/)
  assert.match(guardErrorText('not covered: Meta Tunnel'), /「Meta Tunnel」.*虚拟网卡/)
  assert.match(setupErrorText('msiexec exit 1618'), /正在装别的软件/)
  assert.match(setupErrorText('SHA256 mismatch: a.msi'), /核对不上/)
  assert.equal(setupErrorText('没见过的'), '没见过的')
})

test('内核日志行的正文', () => {
  assert.deepEqual(logMessage('time="x" level=info msg="a \\"b\\" c"'), { level: 'info', msg: 'a "b" c' })
  assert.deepEqual(logMessage('level=warning msg=plain'), { level: 'warning', msg: 'plain' })
  assert.equal(logMessage('别的输出'), null)
})

// 放最后：卸完接管组件就没了
test('卸驱动中途不给取消，写明原因；后台任务里看得到，卸完收起', { timeout: 20_000 }, async () => {
  const a = await call('POST', '/uninstall', {})
  assert.equal(a.status, 200, a.data.error)
  const bg = listJobs().at(-1)!
  const why = '正在装或卸驱动，中途停不下来'
  assert.deepEqual([bg.title, bg.tool, bg.status], ['卸载接管组件', 'app-proxy', 'running'])
  const live = (await call('GET', '')).data
  assert.equal(live.job?.noCancel, why)
  assert.deepEqual([bg.cancelable, bg.noCancel], [false, why])
  const no = await call('POST', '/job/cancel', {})
  assert.deepEqual([no.status, no.data.error], [400, why])
  while (bg.status === 'running') await new Promise((r) => setTimeout(r, 20))
  assert.equal(bg.status, 'done')
  const end = (await call('GET', '')).data
  assert.deepEqual([end.job, end.capture.state], [null, 'missing'])
})
