/**
 * 在一台真的 Windows 上把「程序走代理」装起来跑一遍，专门找漏连：
 *   npx tsx scripts/app-proxy/check-windows.mjs
 * 会真的装 WinpkFilter 驱动、ProxiFyre 和兜底服务，要管理员权限，跑完卸掉。给 GitHub 的一次性机器用，不要在自己电脑上跑。
 *
 * 名单里的程序（换了名字的 node.exe）一直往一个公网地址发请求，同时关开关、断代理、杀组件；
 * 回来的只要有一次是真网站的内容，就是漏了。旁边一个没进名单的程序跟着发，它必须一直直接连得上。
 * 一步没过不停下，全部跑完再一起报，免得改一处要等一整轮。
 */
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PASS, USER, startLab } from './lab.mjs'

if (process.platform !== 'win32' || !process.env.CI) {
  console.error('只在 CI 的 Windows 机器上跑：它会往系统里装驱动和服务')
  process.exit(1)
}

const PROBER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'prober.mjs')
const BOX = 'C:\\aptest'
const GUARD = 'AgentPanelNetGuard'
const ENGINE = 'ProxiFyreService'
/** 跑代理内核的服务 */
const CORE = 'AgentPanelProxyKernel'
const CORE_DIR = path.join(process.env.ProgramData, 'AgentPanel', 'kernel')
const lab = await startLab()
Object.assign(process.env, lab.env, { AGENT_PANEL_DATA: mkdtempSync(path.join(tmpdir(), 'app-proxy-')) })
const A = await import('../../server/tools/app-proxy/actions.ts')
const { currentJob, overview } = await import('../../server/tools/app-proxy/state.ts')
const { startKernel, stopKernel } = await import('../../server/tools/app-proxy/kernel.ts')
const { kernelPath } = await import('../../server/tools/app-proxy/packages.ts')
const { windowsCapture } = await import('../../server/tools/app-proxy/capture/windows.ts')
const { setLang } = await import('../../shared/i18n.ts')
setLang('zh')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(what, fn, ms = 30_000) {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > end) throw new Error(`等不到：${what}`)
    await sleep(100)
  }
}
const sh = (cmd, ...args) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8' })
  return `${r.stdout ?? ''}${r.stderr ?? ''}`.trim()
}
// 一条请求要占五个本机端口（接管组件、内核、三跳假链路），密集测试会把默认的一万六千个用完
sh('netsh', 'int', 'ipv4', 'set', 'dynamicport', 'tcp', 'start=20000', 'num=45000')
const kill = (image) => sh('taskkill', '/F', '/IM', image)
const guardStatus = () => {
  const f = path.join(process.env.ProgramFiles, 'AgentPanel', 'NetGuard', 'status.txt')
  return existsSync(f) ? readFileSync(f, 'utf8').trim().replaceAll('\n', ' ') : '没有状态文件'
}

// —— 扮演程序 ——

/** node.exe 换个名字：兜底和接管都按路径认程序 */
function program(...parts) {
  const file = path.join(BOX, ...parts)
  mkdirSync(path.dirname(file), { recursive: true })
  copyFileSync(process.execPath, file)
  return file
}
const LISTED = program('app-1.0.0', 'listed.exe')
// 版本号下面还有一层校验值：Claude 桌面版就这样放 Claude Code
const SECOND = program('second', '2.1.354', '3c0bcad9fa80', 'second.exe')
const CHILD = program('child', 'child.exe')
const FREE = program('free', 'free.exe')
/** 让程序跑一次。不能同步等：假链路的服务端就在这个进程里，等着它就没人应答了 */
const ask = (exe, ...args) =>
  new Promise((resolve) => {
    const p = spawn(exe, [PROBER, ...args], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 20_000 })
    let out = ''
    let err = ''
    p.stdout.on('data', (d) => (out += d))
    p.stderr.on('data', (d) => (err += d))
    p.on('error', (e) => resolve({ r: 'error', why: e.message }))
    p.on('close', () => {
      try {
        resolve(JSON.parse(out.trim().split('\n').at(-1)))
      } catch {
        resolve({ r: 'error', why: err || out })
      }
    })
  })

/** 一直在发请求的程序，结果都留着 */
function looper(exe, every, mode = 'loop') {
  const rows = []
  const p = spawn(exe, [PROBER, mode, String(every)], { stdio: ['pipe', 'pipe', 'inherit'] })
  let rest = ''
  p.stdout.on('data', (d) => {
    const lines = (rest + d).split('\n')
    rest = lines.pop()
    for (const l of lines) rows.push(JSON.parse(l))
  })
  return { rows, last: () => rows.at(-1)?.r, stop: () => p.kill() }
}
const count = (rows, from, to = Infinity) => {
  const n = { proxy: 0, direct: 0, blocked: 0 }
  for (const x of rows) if (x.t >= from && x.t < to) n[x.r]++
  return n
}

/** 连不上的都是什么原因，各几条 */
const reasons = (rows) => {
  const n = {}
  for (const x of rows) n[x.why || x.r] = (n[x.why || x.r] ?? 0) + 1
  return n
}

// —— 记账 ——

const report = []
/** 连着三步没过，多半是同一个毛病，后面每步都要等满超时：跳到卸载，早点看日志 */
const stuck = () => report.length > 3 && report.slice(-3).every((r) => !r.ok)
async function step(name, fn, always = false) {
  const at = Date.now()
  if (!always && stuck()) return void report.push({ ok: false, name, note: '前面连着三步没过，没跑' })
  try {
    const note = (await fn()) ?? ''
    report.push({ ok: true, name, note })
    console.log(`✓ ${name}（${((Date.now() - at) / 1000).toFixed(1)} 秒）${note}`)
  } catch (e) {
    report.push({ ok: false, name, note: e.message })
    console.log(`✗ ${name}：${e.message}`)
    console.log(`   兜底：${guardStatus()}`)
    console.log(`   最近 30 条：${JSON.stringify(reasons(listed?.rows.slice(-30) ?? []))}`)
    console.log(
      `   ${[GUARD, ENGINE, CORE].map((s) => `${s} ${sh('sc.exe', 'query', s).match(/STATE.*/)?.[0]}`).join('；')}`,
    )
    const o = await overview()
    console.log(`   ${JSON.stringify({ capture: o.capture, kernel: o.kernel, programs: o.programs })}`)
  }
}

let listed
let free
let udp
/**
 * 做一件会断网的事，这期间一条直连都不许有。settle 之后（该断的已经断了）到结束，还要求全部连不上。
 * 返回这段时间的计数
 */
async function mustStayOff(act, { ms = 4000, settle = 1500 } = {}) {
  const from = Date.now()
  await act()
  const off = Date.now() + settle
  await sleep(settle + ms)
  const all = count(listed.rows, from)
  const later = count(listed.rows, off)
  assert.equal(
    all.direct,
    0,
    `漏了 ${all.direct} 条直连：${JSON.stringify(listed.rows.find((x) => x.t >= from && x.r === 'direct'))}`,
  )
  assert.equal(later.proxy, 0, `该断网了，还有 ${later.proxy} 条从代理出去`)
  assert.ok(later.blocked > 0, '这段时间没有请求')
  assert.ok(count(free.rows, from).direct > 0, '没进名单的程序也连不上了')
  return `拦下 ${all.blocked} 条，直连 0 条`
}
/** 做一件会恢复（或只闪一下）的事：等它重新走上代理，全程不许有直连 */
async function mustComeBack(act, { ms = 40_000, from = Date.now() } = {}) {
  await act()
  await sleep(300)
  await until('重新走上代理', () => listed.rows.slice(-5).every((x) => x.r === 'proxy' && x.t > from + 300), ms)
  const n = count(listed.rows, from)
  assert.equal(
    n.direct,
    0,
    `漏了 ${n.direct} 条直连：${JSON.stringify(listed.rows.find((x) => x.t >= from && x.r === 'direct'))}`,
  )
  const lastBad = listed.rows.findLast((x) => x.t >= from && x.r !== 'proxy')
  return `断了 ${lastBad ? ((lastBad.t - from) / 1000).toFixed(1) : 0} 秒，拦下 ${n.blocked} 条，直连 0 条`
}

/** 做一件不该断网的事：之后 ms 毫秒里一条都没断，开着的长连接也还在 */
async function mustNotBreak(act, ms) {
  const h = holder()
  await h.held
  const from = Date.now()
  try {
    await act()
    await sleep(ms)
    const n = count(listed.rows, from)
    const bad = listed.rows.find((x) => x.t >= from && x.r !== 'proxy')
    assert.equal(n.direct + n.blocked, 0, `断过：${JSON.stringify(n)}，第一条 ${JSON.stringify(bad)}`)
    assert.ok(n.proxy > 0, '这段时间没有请求')
    assert.equal(h.closed(), 0, `开着的连接 ${h.closed() - from} 毫秒后断了`)
    return `${n.proxy} 条都从代理出去，开着的连接没断`
  } finally {
    h.stop()
  }
}
/** 开着一条一直有数据的连接 */
function holder() {
  const p = spawn(LISTED, [PROBER, 'hold'], { stdio: ['ignore', 'pipe', 'inherit'] })
  let out = ''
  p.stdout.on('data', (d) => (out += d))
  return {
    held: until('长连接开起来', () => out.includes('held')),
    closed: () => Number(/"closed":(\d+)/.exec(out)?.[1] ?? 0),
    stop: () => p.kill(),
  }
}

/**
 * 动接管组件和兜底服务时，另开一个程序每 15 毫秒发一次：几十毫秒的空当 60 毫秒一次的请求碰不上。
 * crash：进程被强行杀掉的那几毫秒没人来得及收回放行，漏了几条只记下来，不算没过
 */
async function dense(run, { crash = false } = {}) {
  const d = looper(LISTED, 15)
  try {
    await until('密集请求走上代理', () => d.rows.slice(-5).filter((x) => x.r === 'proxy').length === 5)
    const from = Date.now()
    const note = await run(from)
    const n = count(d.rows, from)
    if (!crash) assert.equal(n.direct, 0, `密集请求漏了 ${n.direct} 条：${JSON.stringify(n)}`)
    return `${note}；密集请求 ${n.proxy + n.blocked + n.direct} 条，直连 ${n.direct} 条`
  } finally {
    d.stop()
  }
}
const state = async (id) => (await overview()).programs[id]?.state
const ids = {}

/**
 * 数网卡上真的发出去几个去名单程序那个 UDP 地址的包：发完就关的 UDP 等不到回音，漏没漏只能在网卡上看。
 * 用 Windows 自带的 pktmon，只看实体网卡那一层，被接管组件转走的不会到那里
 */
async function onWire(act) {
  const etl = path.join(BOX, `wire-${Date.now()}.etl`)
  sh('pktmon', 'filter', 'remove')
  sh('pktmon', 'filter', 'add', 'ntp', '-i', '162.159.200.1', '-t', 'UDP', '-p', '123')
  const started = sh('pktmon', 'start', '--capture', '--comp', 'nics', '--pkt-size', '64', '--file-name', etl)
  try {
    await act()
  } finally {
    sh('pktmon', 'stop')
  }
  sh('pktmon', 'etl2txt', etl, '--out', `${etl}.txt`)
  // 它写的是 UTF-16
  const text = existsSync(`${etl}.txt`) ? readFileSync(`${etl}.txt`, 'utf16le') : started
  const lines = text.split('\n').filter((l) => /> 162\.159\.200\.1\.123/.test(l))
  // 一个包在一块网卡上只记一次；同一块网卡有好几层时会重复，按来源端口去重
  return { n: new Set(lines.map((l) => /\.(\d+) > 162/.exec(l)?.[1])).size, text }
}

await step('测法本身靠得住：没装之前，程序直接连得到公网', async () => {
  assert.equal((await ask(LISTED, 'once')).r, 'direct')
  assert.equal((await ask(FREE, 'udpfree')).r, 'direct', 'UDP 对时没有回音，后面的 UDP 检查不作数')
  const w = await onWire(() => ask(LISTED, 'udpburst', '20', '0'))
  assert.equal(w.n, 20, `发了 20 个 UDP，网卡上数到 ${w.n} 个，后面的不作数：\n${w.text.slice(-2000)}`)
})
// 和面板启动时一样接上：检测完线路转不转 UDP，名单跟着换
await A.autoStartAppProxy()

/** 等安装或卸载做完，边做边把每一步的结果打出来；成功后作业会清掉，出错时留着原因 */
async function jobDone(ms) {
  const seen = new Set()
  await until(
    '装完或卸完',
    () => {
      for (const s of currentJob()?.steps ?? []) {
        const line = `   ${s.state} ${s.title}`
        if (s.state !== 'wait' && !seen.has(line)) console.log(`${line} ${s.detail}`)
        seen.add(line)
      }
      return !currentJob()?.running
    },
    ms,
  )
  assert.equal(currentJob()?.error ?? '', '')
}

await step('安装：驱动、ProxiFyre、兜底服务', async () => {
  A.install()
  await jobDone(6 * 60_000)
})
// 没装上的话后面每一步都会「漏」，看了也没用
if (!report.at(-1).ok) process.exit(1)

await step('加静态 IP（先经过订阅节点）和一个程序：它从静态 IP 出去', async () => {
  await A.createSub(lab.subUrl, '')
  const sub = (await overview()).config.proxies[0].id
  await A.createStatic({
    name: '',
    host: '127.0.0.1',
    port: lab.ports.static,
    user: USER,
    password: PASS,
    protocol: 'socks5',
    through: sub,
    exit: true,
    programs: [],
  })
  await A.addPrograms({ items: [{ name: 'listed', exe: LISTED, cli: '' }], via: '' })
  const o = await overview()
  ids.static = o.config.exit
  ids.listed = o.config.programs[0].id
  await until('状态变成走代理', async () => (await state(ids.listed)) === 'on')
  const at = Date.now()
  const got = []
  // 刚装完驱动时网卡会重新接一次，头一两条可能连不上：记下来，不许是直连
  await until('走上代理', async () => {
    got.push(await ask(LISTED, 'once'))
    assert.notEqual(got.at(-1).r, 'direct', JSON.stringify(got))
    return got.at(-1).r === 'proxy'
  })
  return `状态变成走代理后 ${Date.now() - at} 毫秒走通：${JSON.stringify(reasons(got))}`
})
listed = looper(LISTED, 60)
free = looper(FREE, 1000)
await sleep(1500)

await step('它启动的程序也走代理；没进名单的程序照常直接连', async () => {
  const child = await ask(LISTED, 'child', CHILD)
  assert.equal(child.r, 'proxy', JSON.stringify(child))
  assert.equal((await ask(CHILD, 'once')).r, 'direct')
  assert.equal((await ask(FREE, 'once')).r, 'direct')
})

await step('代理内核由系统服务跑，用的是权限最小的账号，存下来的配置看不出密码', async () => {
  const who = sh(
    'powershell.exe',
    '-NoProfile',
    '-Command',
    "Get-CimInstance Win32_Process -Filter \"Name='mihomo.exe'\" | ForEach-Object { $_.ExecutablePath + ' ' + (Invoke-CimMethod -InputObject $_ -MethodName GetOwner).User }",
  )
  assert.match(who, /AgentPanel\\NetGuard\\mihomo\.exe LOCAL SERVICE/)
  const saved = readFileSync(path.join(CORE_DIR, 'kernel.dat'))
  for (const s of [PASS, lab.subUrl]) assert.ok(!saved.includes(Buffer.from(s)), '配置没加密')
  return who
})

/** 发 200 个 UDP，每个换一个本机端口、发完过 hold 毫秒关：代理收到几个，网卡上直接出去几个 */
async function burst(hold) {
  const seen = () => lab.hops.filter((h) => h.hop === 'site' && h.to === 'udp').length
  const before = seen()
  const w = await onWire(async () => {
    await ask(LISTED, 'udpburst', '200', String(hold))
    await sleep(1500)
  })
  const got = seen() - before
  return { got, direct: w.n, note: `发了 200 个，代理收到 ${got} 个，直接出去 ${w.n} 个` }
}
await step('UDP 默认不开：发完马上关的也一个都不直接出去', async () => {
  await until('测出这条线路转 UDP', async () => (await overview()).config.proxies.every((p) => p.udp === 'yes'))
  const b = await burst(0)
  assert.deepEqual([b.got, b.direct], [0, 0], b.note)
  return b.note
})
await step('打开「UDP 也走代理」：从代理出去；没进名单的照常直接出去', async () => {
  await A.patchProgram(ids.listed, { udp: true })
  const got = []
  await until('UDP 走上代理', async () => {
    got.push(await ask(LISTED, 'udp'))
    assert.notEqual(got.at(-1).r, 'direct', JSON.stringify(got))
    return got.at(-1).r === 'proxy'
  })
  assert.equal((await ask(FREE, 'udpfree')).r, 'direct')
  udp = looper(LISTED, 200, 'udploop')
  return JSON.stringify(reasons(got))
})
for (const [hold, name] of [
  [0, '马上'],
  [5, '过 5 毫秒'],
  [20, '过 20 毫秒'],
  [50, '过 50 毫秒'],
  [200, '过 0.2 秒'],
])
  await step(`UDP：每条换一个本机端口、发完${name}关`, async () => {
    udp.stop()
    await sleep(500)
    const b = await burst(hold)
    udp = looper(LISTED, 200, 'udploop')
    // 端口关得太快，接管组件来不及查是哪个程序发的，漏多少只记下来（所以默认不开，ADR 0111）；开着 0.2 秒的一个都不许漏
    if (hold >= 200) assert.deepEqual([b.got, b.direct], [200, 0], b.note)
    return b.note
  })
await step('关掉「UDP 也走代理」：UDP 出不去，网页照常；不断已经开着的连接', async () => {
  const note = await mustNotBreak(() => A.patchProgram(ids.listed, { udp: false }), 1500)
  assert.equal((await ask(LISTED, 'udp')).r, 'blocked')
  await A.patchProgram(ids.listed, { udp: true })
  assert.equal((await ask(LISTED, 'udp')).r, 'proxy')
  return note
})

await step('程序更新后换了版本号文件夹：还是走代理，原来开着的连接不断', async () => {
  const exe = program('app-1.0.1', 'listed.exe')
  const r = await ask(exe, 'once')
  assert.equal(r.r, 'proxy', JSON.stringify(r))
  // 兜底服务半分钟看一次有没有新的版本文件夹
  const note = await mustNotBreak(() => {}, 34_000)
  assert.equal((await ask(exe, 'once')).r, 'proxy')
  return note
})

await step('电脑上别的代理软件的端口：名单里的程序连不上，别的程序照常', async () => {
  const s = createServer((c) => c.on('error', () => {}).end())
  await new Promise((r) => s.listen(18999, '127.0.0.1', r))
  process.env.HTTPS_PROXY = 'http://127.0.0.1:18999'
  try {
    assert.equal((await ask(LISTED, 'tcp', '18999')).r, 'open')
    const note = await mustNotBreak(() => A.lookLocalProxies(), 1500)
    assert.equal((await ask(LISTED, 'tcp', '18999')).r, 'blocked')
    assert.equal((await ask(FREE, 'tcp', '18999')).r, 'open')
    assert.deepEqual((await overview()).pointed, ['127.0.0.1:18999'])
    return note
  } finally {
    delete process.env.HTTPS_PROXY
    s.close()
  }
})
await step('改完名单后恢复', () => mustComeBack(async () => {}))

await step('关掉程序的开关：马上断网，正开着的连接也断', async () => {
  const h = holder()
  await h.held
  const at = Date.now()
  const note = await mustStayOff(() => A.patchProgram(ids.listed, { enabled: false }))
  const closed = h.closed()
  h.stop()
  assert.ok(closed, '开着的连接没断')
  return `${note}；开着的连接 ${closed - at} 毫秒后断`
})
await step('打开开关：恢复', () => mustComeBack(() => A.patchProgram(ids.listed, { enabled: true })))
await step('关掉总开关', () => mustStayOff(() => A.patchMain({ on: false })))
await step('打开总开关：恢复', () => mustComeBack(() => A.patchMain({ on: true })))
await step('关掉代理', () => mustStayOff(() => A.patchProxy(ids.static, { enabled: false })))
await step('打开代理：恢复', () => mustComeBack(() => A.patchProxy(ids.static, { enabled: true })))
await step('静态 IP 断线：断网', () => mustStayOff(() => lab.stop('static')))
await step('静态 IP 恢复：接着用', () =>
  mustComeBack(async () => {
    await lab.start('static')
    await A.checkNow(ids.static)
  }),
)
await step('代理内核停掉：断网', () => mustStayOff(stopKernel))
await step('代理内核重新起来：恢复', () => mustComeBack(startKernel))
await step('强行结束代理内核：服务把它拉起来，恢复', () => mustComeBack(() => kill('mihomo.exe')))

/** 面板关着：它碰不到内核的服务，服务自己照着存下来的起 */
const { kernelService } = windowsCapture
await step('面板关着，代理内核的服务停了：断网', () => {
  windowsCapture.kernelService = async () => ({ pipe: String.raw`\\.\pipe\nobody`, why: async () => '面板关着' })
  return mustStayOff(() => sh('sc.exe', 'stop', CORE))
})
await step('面板关着，服务重新启动（像重启了电脑）：不靠面板，自己恢复', async () => {
  const note = await mustComeBack(() => sh('sc.exe', 'start', CORE))
  assert.notEqual((await overview()).kernel.state, 'running', '面板接上了，这一步不作数')
  return note
})
await step('面板再打开：接回去，连着的不断', async () => {
  const note = await mustNotBreak(async () => {
    windowsCapture.kernelService = kernelService
    await startKernel()
  }, 1500)
  assert.equal((await overview()).kernel.state, 'running')
  return note
})

await step('强行结束 ProxiFyre：断网，自己拉起来后恢复', () =>
  dense((from) => mustComeBack(() => kill('ProxiFyre.exe'), { from }), { crash: true }),
)
await step('连着结束三次', () =>
  dense(
    (from) =>
      mustComeBack(
        async () => {
          for (let i = 0; i < 3; i++) {
            kill('ProxiFyre.exe')
            await sleep(1500)
          }
        },
        { from },
      ),
    { crash: true },
  ),
)
for (const n of ['一', '二', '三'])
  await step(`在「服务」里停掉 ProxiFyre，第${n}次：恢复前一直断着`, () =>
    dense((from) => mustComeBack(() => sh('sc.exe', 'stop', ENGINE), { from })),
  )
await step('强行结束兜底服务：断网，Windows 把它拉起来后恢复', () =>
  dense((from) => mustComeBack(() => kill(`${GUARD}.exe`), { from })),
)
await step('停掉兜底服务：一直断着', () => dense(() => mustStayOff(() => sh('sc.exe', 'stop', GUARD))))
await step('两个都停着（像刚开机、服务还没起来）：还是断着', () => mustStayOff(() => sh('sc.exe', 'stop', ENGINE)))
await step('重新启动兜底服务：恢复', () => mustComeBack(() => sh('sc.exe', 'start', GUARD)))

/** 扮演别的代理软件：开着虚拟网卡，把整台电脑的流量都收过去再直接连出去 */
await step('别的代理软件开着虚拟网卡：不能从它那里绕出去', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'other-proxy-'))
  writeFileSync(
    path.join(dir, 'config.yaml'),
    JSON.stringify({
      mode: 'rule',
      'log-level': 'info',
      ipv6: false,
      tun: { enable: true, stack: 'gvisor', device: 'aptest', 'auto-route': true, 'auto-detect-interface': true },
      rules: ['MATCH,DIRECT'],
    }),
  )
  const via = () =>
    sh('powershell.exe', '-NoProfile', '-Command', '(Find-NetRoute -RemoteIPAddress 1.1.1.1)[0].InterfaceAlias')
  const from = Date.now()
  const other = spawn(kernelPath(), ['-d', dir], { stdio: ['ignore', 'pipe', 'pipe'] })
  let out = ''
  other.stdout.on('data', (d) => (out += d))
  other.stderr.on('data', (d) => (out += d))
  try {
    await until('流量改走虚拟网卡', () => via().includes('aptest'))
    assert.equal((await ask(FREE, 'once')).r, 'direct', '别的程序也上不了网，这一步不作数')
    const at = Date.now()
    await sleep(8000)
    const all = count(listed.rows, from)
    const later = count(listed.rows, at)
    console.log(`   兜底：${guardStatus()}`)
    assert.equal(all.direct, 0, `漏了 ${all.direct} 条`)
    return `开着时走代理 ${later.proxy} 条，拦下 ${later.blocked} 条，直连 0 条；页面显示：${(await overview()).capture.detail || '正常'}`
  } catch (e) {
    console.log(out.slice(-2000))
    throw e
  } finally {
    other.kill()
    await sleep(1000)
  }
})
await step('关掉那个虚拟网卡：恢复', () => mustComeBack(async () => {}))

await step('往名单里再加一个程序：原来的那个不漏', async () => {
  const note = await mustComeBack(() => A.addPrograms({ items: [{ name: 'second', exe: SECOND, cli: '' }], via: '' }))
  assert.equal((await ask(SECOND, 'once')).r, 'proxy')
  const updated = await ask(program('second', '2.1.360', 'a81f00c2be17', 'second.exe'), 'once')
  assert.equal(updated.r, 'proxy', `更新后版本号和校验值两层文件夹都变了：${JSON.stringify(updated)}`)
  return note
})
await step('移除第二个：它恢复直接上网，原来的那个不漏', async () => {
  const id = (await overview()).config.programs.find((p) => p.name === 'second').id
  const note = await mustComeBack(() => A.removeProgram(id))
  assert.equal((await ask(SECOND, 'once')).r, 'direct')
  return note
})

// 卸载会把日志一起删掉，没过的话先打出来
if (report.some((r) => !r.ok))
  for (const file of [
    path.join(CORE_DIR, 'kernel.log'),
    ...['AgentPanel\\NetGuard\\guard.log', 'ProxiFyre\\logs\\logfile.txt', 'ProxiFyre\\app-config.json'].map((f) =>
      path.join(process.env.ProgramFiles, f),
    ),
  ])
    console.log(
      `== ${file}\n${existsSync(file) ? readFileSync(file, 'utf8').split('\n').slice(-120).join('\n') : '没有'}`,
    )

const leaveAt = Date.now()
await step('从走上代理到卸载之前，算总账', () => {
  const n = count(listed.rows, 0, leaveAt)
  assert.equal(n.direct, 0, `漏了 ${n.direct} 条直连`)
  return `走代理 ${n.proxy} 条，拦下 ${n.blocked} 条，直连 0 条`
})
await step('UDP 的总账', () => {
  const n = count(udp?.rows ?? [], 0, leaveAt)
  udp?.stop()
  assert.ok(n.proxy > 0, `没有从代理出去的：${JSON.stringify(n)}`)
  assert.equal(n.direct, 0, `漏了 ${n.direct} 条直连，共 ${n.proxy + n.direct + n.blocked} 条`)
  return `走代理 ${n.proxy} 条，没出去 ${n.blocked} 条，直连 0 条`
})

const uninstalled = async () => {
  A.uninstall()
  await jobDone(3 * 60_000)
  assert.equal((await ask(LISTED, 'once')).r, 'direct')
  for (const s of [GUARD, ENGINE, CORE, 'NDISRD']) assert.match(sh('sc.exe', 'query', s), /1060/, `${s} 还在`)
  assert.ok(!existsSync(path.join(process.env.ProgramFiles, 'AgentPanel', 'NetGuard')), '兜底服务的目录还在')
  assert.ok(!existsSync(CORE_DIR), '代理内核的目录还在')
  assert.equal((await overview()).capture.state, 'missing')
}
await step('卸载：组件、规则都去掉，程序恢复直接上网', uninstalled, true)

const all = count(listed.rows, leaveAt)
const bad = report.filter((r) => !r.ok)
const lines = [
  ...report.map(
    (r) => `| ${r.ok ? '✓' : '✗'} | ${r.name} | ${String(r.note).replaceAll('|', '/').replaceAll('\n', ' ')} |`,
  ),
  '',
  `名单里的程序一共发了 ${listed.rows.length} 次请求；开始卸载以后：走代理 ${all.proxy}，拦下 ${all.blocked}，直接连 ${all.direct}。`,
]
console.log(`\n${lines.at(-1)}\n${bad.length ? `没过 ${bad.length} 步` : `全部 ${report.length} 步通过`}`)
if (process.env.GITHUB_STEP_SUMMARY)
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `| | 步骤 | 结果 |\n| --- | --- | --- |\n${lines.join('\n')}\n`)
listed.stop()
free.stop()
await stopKernel()
await lab.close()
process.exit(bad.length ? 1 : 0)
