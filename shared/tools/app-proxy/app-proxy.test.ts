import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setLang } from '../../i18n.ts'
import { areaOf, isNotice } from './areas.ts'
import { buildProxifyreConfig, coversExe, matchPath } from './capture-config.ts'
import { exeOfIcon, installedApps, runningApps, sameExe, type RawApps } from './installed.ts'
import { REJECT, buildKernelConfig, usableNodes, type KernelInput } from './kernel-config.ts'
import { dialErrorText, parseKernelLine } from './kernel-log.ts'
import { AppProxyConfig, type SubProxy } from './schema.ts'
import { parseStaticLine, parseStaticLines } from './static-ip.ts'
import { closedBy, programState, usersOf, type World } from './status.ts'
import { findStrays, type Proc } from './strays.ts'
import { udpPrograms, udpWay } from './udp.ts'

setLang('zh') // 断言对的是中文原文

const sub = (o: object = {}) => ({ kind: 'sub', id: 'sub1', name: '机场', ...o })
const fixed = (o: object = {}) => ({ kind: 'static', id: 'st1', name: '静态', host: '203.0.113.9', port: 443, ...o })
const app = (o: object = {}) => ({ id: 'a1', name: 'Codex', exe: 'C:\\x\\codex.exe', port: 17900, ...o })
const conf = (o: object = {}) =>
  AppProxyConfig.parse({ exit: 'st1', proxies: [sub(), fixed({ through: 'sub1' })], programs: [app()], ...o })

// —— 静态 IP ——

test('静态 IP 一行：常见写法都拆得开，密码里的冒号不丢', () => {
  const ok = { host: '203.0.113.9', port: 443, user: 'u', password: 'p' }
  assert.deepEqual(parseStaticLine('203.0.113.9:443:u:p'), { ...ok, protocol: '' })
  assert.deepEqual(parseStaticLine('  203.0.113.9:443:u:p:q \r\n别的'), { ...ok, password: 'p:q', protocol: '' })
  assert.deepEqual(parseStaticLine('u:p:203.0.113.9:443'), { ...ok, protocol: '' })
  assert.deepEqual(parseStaticLine('203.0.113.9 443 u p'), { ...ok, protocol: '' })
  assert.deepEqual(parseStaticLine('203.0.113.9|443|u|p'), { ...ok, protocol: '' })
  assert.deepEqual(parseStaticLine('socks5://u:p%40@203.0.113.9:443/'), { ...ok, password: 'p@', protocol: 'socks5' })
  assert.deepEqual(parseStaticLine('http://203.0.113.9:443'), { ...ok, user: '', password: '', protocol: 'http' })
  // 密码里裸的 % 不是网址编码，按原样
  assert.equal(parseStaticLine('u:100%@proxy.example:1080')?.password, '100%')
})

test('静态 IP 一行：拆不开的返回空，不猜', () => {
  for (const s of ['', '203.0.113.9', '203.0.113.9:70000:u:p', 'ss://abc@1.2.3.4:443', '443:203.0.113.9'])
    assert.equal(parseStaticLine(s), null, s)
})

test('静态 IP 一次粘贴好几行：空行跳过，重复的只留一个，拆不开的列出来', () => {
  const got = parseStaticLines(
    '203.0.113.9:443:u:p\r\n\n 203.0.113.9:443:u:换了密码 \n203.0.113.10:443:u:p\n这行不对\n',
  )
  assert.deepEqual(
    got.list.map((x) => x.host),
    ['203.0.113.9', '203.0.113.10'],
  )
  assert.deepEqual(got.bad, ['这行不对'])
})

// —— 节点 ——

test('按节点名认地区，公告不算节点', () => {
  const areas = { '🇭🇰 香港 01': 'hk', 'HK-IEPL-02': 'hk', 'JP Tokyo': 'jp', '美国 洛杉矶': 'us', 'Phuket 01': 'other' }
  for (const [name, area] of Object.entries(areas)) assert.equal(areaOf(name), area, name)
  for (const s of ['剩余流量：94 GB', '套餐到期：2029-12-31', '官网 example.com']) assert.ok(isNotice(s), s)
  assert.ok(!isNotice('香港 01'))
})

test('只在选的地区里挑；固定一个节点时不按地区过滤', () => {
  const nodes = ['香港 01', '日本 01', '剩余流量：1 GB'].map((name) => ({ name, area: areaOf(name) }))
  const names = (o: object) => usableNodes(conf({ proxies: [sub(o)] }).proxies[0] as SubProxy, nodes).map((n) => n.name)
  assert.deepEqual(names({}), ['香港 01', '日本 01'])
  assert.deepEqual(names({ areas: ['jp'] }), ['日本 01'])
  assert.deepEqual(names({ areas: ['jp'], mode: 'pick', node: '香港 01' }), ['香港 01', '日本 01'])
})

// —— 内核配置：除了指定的代理没有别的出路 ——

type Group = { name: string; type: string; proxies?: string[]; filter?: string; 'empty-fallback'?: string }
function kernelOf(config: AppProxyConfig, extra: Partial<KernelInput> = {}) {
  const c = buildKernelConfig({
    config,
    passwords: { st1: 'secret' },
    nodes: { sub1: [{ name: '香港 (01)' }, { name: '日本 01' }] },
    controller: { port: 1, secret: 's' },
    checkPorts: { sub1: 2, st1: 3 },
    subFile: (id) => `./subs/${id}.yaml`,
    ...extra,
  }) as {
    rules: string[]
    proxies: Record<string, unknown>[]
    listeners: { name: string; port: number; proxy: string; udp?: boolean }[]
    'proxy-groups': Group[]
  }
  return { ...c, group: (name: string) => c['proxy-groups'].find((g) => g.name === name) }
}

test('任何配置下都没有直连：组里没节点也落到 REJECT，规则只有一条', () => {
  const cases = [
    conf(),
    conf({ on: false }),
    conf({ exit: '', programs: [app({ via: 'gone' })] }),
    conf({ proxies: [sub({ areas: ['kr'] }), fixed({ through: 'gone' })] }),
    conf({ proxies: [sub({ mode: 'pick', node: '没有了', autoNext: false })], exit: 'sub1' }),
  ]
  for (const c of cases) {
    const k = kernelOf(c)
    assert.deepEqual(k.rules, ['MATCH,REJECT'])
    assert.ok(k['proxy-groups'].every((g) => g['empty-fallback'] === REJECT))
    assert.ok(!JSON.stringify(k).includes('DIRECT'))
    // 每个程序的端口只认自己的组，不经过规则；UDP 和 TCP 走同一条
    for (const a of c.programs) {
      const l = k.listeners.find((x) => x.port === a.port)
      assert.equal(l?.proxy, `p-${a.id}`)
      assert.equal(l?.udp, true)
    }
  }
})

test('开关关着的组默认选 REJECT：重新载入配置那一刻也不放出去', () => {
  assert.deepEqual(kernelOf(conf()).group('p-a1')?.proxies, ['gate-st1', REJECT])
  assert.deepEqual(kernelOf(conf({ on: false })).group('p-a1')?.proxies, [REJECT, 'gate-st1'])
  assert.deepEqual(kernelOf(conf({ programs: [app({ enabled: false })] })).group('p-a1')?.proxies, [REJECT, 'gate-st1'])
  const off = conf({ proxies: [sub(), fixed({ through: 'sub1', enabled: false })] })
  assert.deepEqual(kernelOf(off).group('gate-st1')?.proxies, [REJECT, 'real-st1'])
})

test('走的代理被删了：程序没有出路，静态 IP 也不会悄悄变成直接连', () => {
  assert.deepEqual(kernelOf(conf({ programs: [app({ via: 'gone' })] })).group('p-a1')?.proxies, [REJECT])
  const st = (through: string) =>
    kernelOf(conf({ proxies: [sub(), fixed({ through })] })).proxies.find((p) => p.name === 'real-st1')
  assert.equal(st('sub1')?.['dialer-proxy'], 'gate-sub1')
  assert.equal(st('gone')?.['dialer-proxy'], REJECT)
  assert.equal(st('')?.['dialer-proxy'], undefined)
})

test('节点名里的括号、反引号当普通字符配', () => {
  const nodes = { sub1: [{ name: '香港 (01) [x2]' }, { name: 'a`b' }] }
  const re = new RegExp(kernelOf(conf(), { nodes }).group('real-sub1')!.filter!)
  assert.ok(re.test('香港 (01) [x2]') && re.test('a`b'))
  assert.ok(!re.test('香港 01'))
  // 一个能用的都没有：谁也匹配不上
  assert.ok(!new RegExp(kernelOf(conf(), { nodes: {} }).group('real-sub1')!.filter!).test('香港'))
})

test('固定一个节点：不许自动换时组里只有它', () => {
  const g = (o: object) =>
    kernelOf(conf({ proxies: [sub({ mode: 'pick', node: '日本 01', ...o })] })).group('real-sub1')!
  assert.equal(g({}).type, 'fallback')
  assert.equal(g({}).filter!.split('`')[0], '^(?:日本 01)$')
  assert.deepEqual([g({ autoNext: false }).type, g({ autoNext: false }).filter], ['select', '^(?:日本 01)$'])
})

test('UDP：每一跳都打开，机场没写 udp 的节点也打开；HTTP 的静态 IP 没有 UDP', () => {
  const k = kernelOf(conf())
  assert.ok(k.listeners.every((l) => l.udp))
  assert.equal(k.proxies.find((p) => p.name === 'real-st1')?.udp, true)
  assert.deepEqual((k as unknown as { 'proxy-providers': Record<string, object> })['proxy-providers'].sub1, {
    type: 'file',
    path: './subs/sub1.yaml',
    'health-check': { enable: false, url: 'https://www.gstatic.com/generate_204', interval: 0 },
    override: { udp: true },
  })
  const http = kernelOf(conf({ proxies: [sub(), fixed({ protocol: 'http' })] }))
  assert.equal(http.proxies.find((p) => p.name === 'real-st1')?.udp, undefined)
})

test('UDP 怎么走：线路测出能转才转；没单独设过时 Agent 不转、别的程序转', () => {
  const way = (udp: string, a: object = {}, full = true) => {
    const c = conf({ proxies: [sub(), fixed({ udp })], programs: [app(a)] })
    return udpWay(c, c.programs[0]!, full)
  }
  assert.equal(way('yes'), 'proxy')
  assert.equal(way('no'), 'line')
  assert.equal(way(''), 'wait')
  assert.equal(way('yes', { cli: 'codex' }), 'tcp')
  assert.equal(way('yes', { cli: 'codex', udp: true }), 'proxy')
  assert.equal(way('yes', { udp: false }), 'tcp')
  // 旧的接管组件不会转 UDP
  assert.equal(way('yes', {}, false), 'old')
  // 走的代理被删了：没有线路可转
  assert.equal(way('yes', { via: 'gone' }), 'wait')
  const c = conf({
    proxies: [sub({ udp: 'no' }), fixed({ udp: 'yes' })],
    programs: [app(), app({ id: 'a2', via: 'sub1' }), app({ id: 'a3', cli: 'codex' })],
  })
  assert.deepEqual(
    udpPrograms(c).map((a) => a.id),
    ['a1'],
  )
})

// —— 接管配置 ——

test('接管按路径认程序，版本号文件夹和应用商店目录换成 *', () => {
  const same = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
  assert.equal(matchPath(same), same)
  assert.equal(matchPath('C:\\a\\Discord\\app-1.0.9\\Discord.exe'), 'C:\\a\\Discord\\*\\Discord.exe')
  assert.equal(matchPath('C:/a/v22.1.0/codex.exe'), 'C:\\a\\*\\codex.exe')
  assert.equal(
    matchPath('C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1.0.0_x64__2p2nqsd0c76g0\\app\\codex.exe'),
    'C:\\Program Files\\WindowsApps\\OpenAI.Codex_*_2p2nqsd0c76g0\\app\\codex.exe',
  )
  const c = buildProxifyreConfig(conf({ programs: [app({ children: false })] }), ['C:\\k\\mihomo.exe'])
  assert.deepEqual(c.proxies[0], {
    id: 'p-a1',
    appNames: ['C:\\x\\codex.exe'],
    includeChildren: false,
    socks5ProxyEndpoint: '127.0.0.1:17900',
    supportedProtocols: ['TCP', 'UDP'],
  })
  assert.deepEqual(c.excludes, ['C:\\k\\mihomo.exe'])
})

test('版本号下面还有一层校验值文件夹：更新后两层都变了也接得住，别的文件夹不放宽', () => {
  const claude = (v: string, hash: string) => `C:\\u\\claude-code\\${v}\\${hash}\\claude.exe`
  const old = claude('2.1.354', '3c0bcad9fa80')
  assert.equal(matchPath(old), 'C:\\u\\claude-code\\*\\*\\claude.exe')
  assert.ok(coversExe(old, claude('2.1.360', 'a81f00c2be17').toUpperCase()))
  assert.ok(!coversExe(old, 'C:\\u\\claude-code\\2.1.360\\claude.exe'))
  assert.ok(!coversExe(old, 'C:\\u\\claude-code\\2.1.360\\a81f00c2be17\\x\\claude.exe'))
  // 不跟在版本号后面的十六进制名字是正经文件夹
  assert.equal(matchPath('C:\\deadbeef\\a.exe'), 'C:\\deadbeef\\a.exe')
})

test('同名又没归名单管的程序要列出来；归它管的、它启动的、说过不用管的不列', () => {
  const proc = (id: number, exe: string, parent = 0, at = id): Proc => ({ id, exe, parent, at })
  const program = app({ name: 'Claude Code', exe: 'C:\\cc\\2.1.354\\3c0bcad9fa80\\claude.exe', children: true })
  const procs = [
    proc(1, 'C:\\cc\\2.1.360\\a81f00c2be17\\claude.exe'),
    proc(2, 'C:\\Windows\\cmd.exe', 1),
    proc(3, 'C:\\b\\claude.exe', 2),
    proc(4, 'D:\\npm\\claude.exe'),
    proc(5, 'D:\\npm\\claude.exe'),
    proc(6, 'D:\\old\\claude.exe'),
    // 父进程的编号被后来的程序占了：不算它启动的
    proc(8, 'E:\\x\\claude.exe', 1, 0),
    proc(9, ''),
  ]
  const c = conf({ programs: [program], ignored: ['d:\\OLD\\claude.exe'] })
  assert.deepEqual(
    findStrays(c, procs).a1?.map((x) => x.exe),
    ['D:\\npm\\claude.exe', 'E:\\x\\claude.exe'],
  )
  // node 谁都在用，同名说明不了什么
  const node = conf({ programs: [app({ exe: 'C:\\n\\node.exe' })] })
  assert.deepEqual(findStrays(node, [proc(1, 'D:\\m\\node.exe')]), {})
})

// —— 内核日志 ——

test('读内核日志：通了、被拦下、连不上', () => {
  const open = '[TCP] 127.0.0.1:5000 --> api.example:443 using p-a1[香港 01]'
  assert.deepEqual(parseKernelLine(open), { kind: 'open', group: 'p-a1', host: 'api.example:443', error: '' })
  assert.equal(parseKernelLine('[TCP] 127.0.0.1:5000 --> api.example:443 using p-a1[REJECT]')?.kind, 'reject')
  const f = parseKernelLine('[TCP] dial p-a1 127.0.0.1:5000 --> api.example:443 error: 1.2.3.4:443 i/o timeout')
  assert.deepEqual([f?.kind, f?.group, f?.host], ['fail', 'p-a1', 'api.example:443'])
  assert.equal(parseKernelLine('Start initial configuration'), null)
  assert.equal(dialErrorText(f!.error), '连接超时，没有回应')
  assert.equal(dialErrorText('proxy: SOCKS5 username/password rejected'), '账号或密码不对')
  assert.equal(dialErrorText('没见过的错误'), '没见过的错误')
})

// —— 本机程序 ——

const raw = (o: Partial<RawApps>): RawApps => ({
  windir: 'C:\\Windows',
  uninstall: [],
  shortcuts: [],
  store: [],
  ...o,
})

test('本机程序：不列 Windows 自带的、运行库、卸载程序；用户自己装的微软软件留着', () => {
  const list = installedApps(
    raw({
      uninstall: [
        { name: 'Discord 1.0.9', publisher: 'Discord Inc.', dir: 'C:\\D', icon: 'C:\\D\\app.ico' },
        { name: 'Microsoft Visual Studio Code (User)', icon: '"C:\\VS\\Code.exe",0', publisher: 'Microsoft' },
        { name: 'Microsoft Edge', icon: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe' },
        { name: 'Microsoft Visual C++ 2022 X64 Minimum Runtime', icon: 'C:\\r\\r.exe' },
        { name: '7-Zip 24.08 (x64)', icon: 'C:\\7z\\Uninstall.exe' },
      ],
      shortcuts: [
        { name: 'Discord', target: 'C:\\D\\app-1.0.9\\Discord.exe' },
        { name: '7-Zip File Manager', target: 'C:\\7z\\7zFM.exe' },
        { name: 'Command Prompt', target: 'C:\\Windows\\System32\\cmd.exe' },
        { name: '卸载 Discord', target: 'C:\\D\\uninstall.exe' },
      ],
      store: [
        { name: 'Codex', exe: 'C:\\Program Files\\WindowsApps\\Codex\\codex.exe' },
        { name: '照片', exe: 'C:\\Program Files\\WindowsApps\\Photos\\p.exe', system: true },
      ],
    }),
  )
  assert.deepEqual(
    list.map((a) => a.name),
    ['7-Zip File Manager', 'Codex', 'Discord', 'Microsoft Visual Studio Code'],
  )
  const discord = list.find((a) => a.name === 'Discord')!
  assert.deepEqual([discord.exe, discord.publisher], ['C:\\D\\app-1.0.9\\Discord.exe', 'Discord Inc.'])
  assert.equal(exeOfIcon('"C:\\VS\\Code.exe",-1'), 'C:\\VS\\Code.exe')
  assert.equal(exeOfIcon('C:\\D\\app.ico'), '')
})

test('正在运行：同一个文件只列一次，去掉系统的', () => {
  const rows = ['C:\\A\\a.exe', 'c:/a/A.exe', 'C:\\Windows\\explorer.exe', ''].map((exe) => ({ exe }))
  assert.deepEqual(
    runningApps(rows, 'C:\\Windows').map((a) => a.name),
    ['a'],
  )
  assert.ok(sameExe('C:\\A\\a.exe', 'c:/a/A.EXE'))
})

// —— 状态 ——

const world = (config: AppProxyConfig, o: Partial<World> = {}): World => ({
  config,
  kernel: true,
  kernelError: '',
  capture: { state: 'running', detail: '' },
  proxies: { sub1: { state: 'ok', why: '' }, st1: { state: 'ok', why: '' } },
  ...o,
})
const stateOf = (c: AppProxyConfig, o: Partial<World> = {}) => programState(world(c, o), c.programs[0]!)

test('程序状态：只有代理通着才算走代理，别的都写清原因', () => {
  assert.equal(stateOf(conf()).state, 'on')
  assert.equal(stateOf(conf({ on: false })).state, 'alloff')
  assert.equal(stateOf(conf({ programs: [app({ enabled: false })] })).state, 'off')
  assert.equal(stateOf(conf({ exit: '' })).state, 'none')
  assert.deepEqual(stateOf(conf(), { proxies: { st1: { state: 'down', why: '静态 IP 连不上' } } }), {
    state: 'down',
    proxy: 'st1',
    why: '静态 IP 连不上',
  })
  assert.equal(stateOf(conf(), { kernel: false, kernelError: '内核退出了' }).why, '内核退出了')
  assert.equal(stateOf(conf(), { capture: { state: 'stopped', detail: '' } }).state, 'core')
  // 接管组件没装时程序在直接上网，不能写成走代理或者停着
  assert.equal(stateOf(conf({ on: false }), { capture: { state: 'missing', detail: '' } }).state, 'bare')
})

test('先经过的订阅关着：走静态 IP 的程序也停着，说清楚是谁关着', () => {
  const c = conf({ proxies: [sub({ enabled: false }), fixed({ through: 'sub1' })] })
  assert.equal(closedBy(c, 'st1')?.name, '机场')
  assert.deepEqual([stateOf(c).state, stateOf(c).why], ['poff', '「机场」关着'])
  assert.deepEqual(
    usersOf(c, 'sub1').map((a) => a.id),
    ['a1'],
  )
})
