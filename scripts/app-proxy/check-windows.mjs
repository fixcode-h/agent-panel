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
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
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
const lab = await startLab()
Object.assign(process.env, lab.env, { AGENT_PANEL_DATA: mkdtempSync(path.join(tmpdir(), 'app-proxy-')) })
const A = await import('../../server/tools/app-proxy/actions.ts')
const { currentJob, overview } = await import('../../server/tools/app-proxy/state.ts')
const { startKernel, stopKernel } = await import('../../server/tools/app-proxy/kernel.ts')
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
const SECOND = program('second', 'second.exe')
const CHILD = program('child', 'child.exe')
const FREE = program('free', 'free.exe')
const ask = (exe, ...args) => {
  const r = spawnSync(exe, [PROBER, ...args], { encoding: 'utf8', timeout: 20_000 })
  try {
    return JSON.parse(r.stdout.trim().split('\n').at(-1))
  } catch {
    return { r: 'error', why: r.stderr || r.stdout }
  }
}

/** 一直在发请求的程序，结果都留着 */
function looper(exe, every) {
  const rows = []
  const p = spawn(exe, [PROBER, 'loop', String(every)], { stdio: ['pipe', 'pipe', 'inherit'] })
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

// —— 记账 ——

const report = []
async function step(name, fn) {
  const at = Date.now()
  try {
    const note = (await fn()) ?? ''
    report.push({ ok: true, name, note })
    console.log(`✓ ${name}（${((Date.now() - at) / 1000).toFixed(1)} 秒）${note}`)
  } catch (e) {
    report.push({ ok: false, name, note: e.message })
    console.log(`✗ ${name}：${e.message}`)
    console.log(`   兜底：${guardStatus()}`)
    console.log(
      `   ${sh('sc.exe', 'query', GUARD).match(/STATE.*/)?.[0]} ${sh('sc.exe', 'query', ENGINE).match(/STATE.*/)?.[0]}`,
    )
    const o = await overview()
    console.log(`   ${JSON.stringify({ capture: o.capture, kernel: o.kernel, programs: o.programs })}`)
  }
}

let listed
let free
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
async function mustComeBack(act, ms = 40_000) {
  const from = Date.now()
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

const state = async (id) => (await overview()).programs[id]?.state
const ids = {}

await step('测法本身靠得住：没装之前，程序直接连得到公网', async () => {
  assert.equal(ask(LISTED, 'once').r, 'direct')
  assert.equal(ask(FREE, 'udp').r, 'direct', 'UDP 对时没有回音，后面的 UDP 检查不作数')
})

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
  })
  await A.addPrograms({ items: [{ name: 'listed', exe: LISTED, cli: '' }], via: '' })
  const o = await overview()
  ids.static = o.config.exit
  ids.listed = o.config.programs[0].id
  await until('状态变成走代理', async () => (await state(ids.listed)) === 'on')
  const r = ask(LISTED, 'once')
  assert.equal(r.r, 'proxy', JSON.stringify(r))
})
listed = looper(LISTED, 60)
free = looper(FREE, 1000)
await sleep(1500)

await step('它启动的程序也走代理；没进名单的程序照常直接连', () => {
  const child = ask(LISTED, 'child', CHILD)
  assert.equal(child.r, 'proxy', JSON.stringify(child))
  assert.equal(ask(CHILD, 'once').r, 'direct')
  assert.equal(ask(FREE, 'once').r, 'direct')
})

await step('UDP 出不去', () => {
  assert.equal(ask(LISTED, 'udp').r, 'blocked')
  assert.equal(ask(FREE, 'udp').r, 'direct')
})

await step('程序更新后换了版本号文件夹：还是走代理', () => {
  const r = ask(program('app-1.0.1', 'listed.exe'), 'once')
  assert.notEqual(r.r, 'direct', JSON.stringify(r))
  return r.r
})

await step('电脑上别的代理软件的端口：名单里的程序连不上，别的程序照常', async () => {
  const s = createServer((c) => c.on('error', () => {}).end())
  await new Promise((r) => s.listen(18999, '127.0.0.1', r))
  process.env.HTTPS_PROXY = 'http://127.0.0.1:18999'
  try {
    assert.equal(ask(LISTED, 'tcp', '18999').r, 'open')
    await A.lookLocalProxies()
    assert.equal(ask(LISTED, 'tcp', '18999').r, 'blocked')
    assert.equal(ask(FREE, 'tcp', '18999').r, 'open')
  } finally {
    delete process.env.HTTPS_PROXY
    s.close()
  }
})
await step('改完名单后恢复', () => mustComeBack(async () => {}))

await step('关掉程序的开关：马上断网，正开着的连接也断', async () => {
  const p = spawn(LISTED, [PROBER, 'hold'], { stdio: ['ignore', 'pipe', 'inherit'] })
  let out = ''
  p.stdout.on('data', (d) => (out += d))
  await until('长连接开起来', () => out.includes('held'))
  const at = Date.now()
  const note = await mustStayOff(() => A.patchProgram(ids.listed, { enabled: false }))
  const closed = Number(/"closed":(\d+)/.exec(out)?.[1] ?? 0)
  p.kill()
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
await step('代理内核停掉（面板关了）：断网', () => mustStayOff(stopKernel))
await step('代理内核重新起来：恢复', () => mustComeBack(startKernel))

await step('强行结束 ProxiFyre：断网，自己拉起来后恢复', () => mustComeBack(() => kill('ProxiFyre.exe')))
await step('连着结束三次', () =>
  mustComeBack(async () => {
    for (let i = 0; i < 3; i++) {
      kill('ProxiFyre.exe')
      await sleep(1500)
    }
  }),
)
await step('在「服务」里停掉 ProxiFyre：恢复前一直断着', () => mustComeBack(() => sh('sc.exe', 'stop', ENGINE)))
await step('强行结束兜底服务：断网，Windows 把它拉起来后恢复', () => mustComeBack(() => kill(`${GUARD}.exe`)))
await step('停掉兜底服务：一直断着', () => mustStayOff(() => sh('sc.exe', 'stop', GUARD)))
await step('两个都停着（像刚开机、服务还没起来）：还是断着', () => mustStayOff(() => sh('sc.exe', 'stop', ENGINE)))
await step('重新启动兜底服务：恢复', () => mustComeBack(() => sh('sc.exe', 'start', GUARD)))

await step('往名单里再加一个程序：原来的那个不漏', async () => {
  const note = await mustComeBack(() => A.addPrograms({ items: [{ name: 'second', exe: SECOND, cli: '' }], via: '' }))
  assert.equal(ask(SECOND, 'once').r, 'proxy')
  return note
})
await step('移除第二个：它恢复直接上网，原来的那个不漏', async () => {
  const id = (await overview()).config.programs.find((p) => p.name === 'second').id
  const note = await mustComeBack(() => A.removeProgram(id))
  assert.equal(ask(SECOND, 'once').r, 'direct')
  return note
})

await step('卸载：组件、规则都去掉，程序恢复直接上网', async () => {
  A.uninstall()
  await jobDone(3 * 60_000)
  assert.equal(ask(LISTED, 'once').r, 'direct')
  for (const s of [GUARD, ENGINE, 'NDISRD']) assert.match(sh('sc.exe', 'query', s), /1060/, `${s} 还在`)
  assert.ok(!existsSync(path.join(process.env.ProgramFiles, 'AgentPanel', 'NetGuard')), '兜底服务的目录还在')
  assert.equal((await overview()).capture.state, 'missing')
})

const all = count(listed.rows, 0)
const bad = report.filter((r) => !r.ok)
const lines = [
  ...report.map(
    (r) => `| ${r.ok ? '✓' : '✗'} | ${r.name} | ${String(r.note).replaceAll('|', '/').replaceAll('\n', ' ')} |`,
  ),
  '',
  `名单里的程序一共发了 ${listed.rows.length} 次请求：走代理 ${all.proxy}，拦下 ${all.blocked}，直接连 ${all.direct}（卸载后的算在直接连里）。`,
]
console.log(`\n${lines.at(-1)}\n${bad.length ? `没过 ${bad.length} 步` : `全部 ${report.length} 步通过`}`)
if (process.env.GITHUB_STEP_SUMMARY)
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `| | 步骤 | 结果 |\n| --- | --- | --- |\n${lines.join('\n')}\n`)
listed.stop()
free.stop()
await stopKernel()
await lab.close()
process.exit(bad.length ? 1 : 0)
