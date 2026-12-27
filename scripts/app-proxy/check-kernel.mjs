/**
 * 用真的 mihomo 把「程序走代理」的服务端跑一遍（接管组件用假的，从程序的本机端口直接发请求）：
 *   npx tsx scripts/app-proxy/check-kernel.mjs（内核见 kernel.mjs，会自己下）
 *   加 --service：内核不由面板起，交给一个假的系统服务跑（Windows 上装了接管组件时就是这样）
 * 每一步都看假网站和各跳收到了什么：该断的时候网站一条都不该收到。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { startKernelService } from './fake-kernel-service.mjs'
import { testKernel } from './kernel.mjs'
import { EXIT, NODES, PASS, USER, startLab, udpViaSocks, viaSocks } from './lab.mjs'

const data = mkdtempSync(path.join(tmpdir(), 'app-proxy-check-'))
const lab = await startLab()
const bin = await testKernel()
const service =
  process.argv.includes('--service') && (await startKernelService({ bin, dir: mkdtempSync(path.join(data, 'svc-')) }))
if (service) process.env.AGENT_PANEL_APP_KERNEL_PIPE = service.pipe
Object.assign(process.env, lab.env, {
  AGENT_PANEL_MIHOMO: bin,
  AGENT_PANEL_DATA: data,
  AGENT_PANEL_APP_CAPTURE: 'fake-installed',
})
const A = await import('../../server/tools/app-proxy/actions.ts')
const { overview } = await import('../../server/tools/app-proxy/state.ts')
const { stopKernel } = await import('../../server/tools/app-proxy/kernel.ts')
const { liveNow } = await import('../../server/tools/app-proxy/live.ts')
const { setLang } = await import('../../shared/i18n.ts')
setLang('zh') // 断言对的是中文原文；服务端模块加载时会按系统语言设一次，所以放在引入之后

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(what, fn, ms = 15_000) {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > end) {
      const o = await overview()
      throw new Error(
        `等不到：${what}\n${JSON.stringify({ programs: o.programs, kernel: o.kernel, proxies: Object.fromEntries(Object.entries(o.proxies).map(([k, v]) => [k, { ...v, checks: v.checks.length }])), events: o.events.slice(0, 8) }, null, 1)}`,
      )
    }
    await sleep(100)
  }
}
let n = 0
async function step(name, fn) {
  const at = Date.now()
  await fn()
  console.log(`✓ ${++n}. ${name}（${Date.now() - at} ms）`)
}
const siteHits = () =>
  lab.hops.filter((h) => h.hop === 'site' && !h.to.startsWith('check.') && !h.to.startsWith('ip.')).length
/** 这时候发请求必须连不上，而且假网站一条都没收到 */
async function blocked(port) {
  const before = siteHits()
  assert.equal(await viaSocks(port, 'blocked.example', { timeoutMs: 2500 }), null)
  assert.equal(siteHits(), before, '断网的时候网站收到了请求')
}
const stateOf = async (id) => (await overview()).programs[id]?.state

try {
  await A.autoStartAppProxy()
  await step('加订阅：读出节点、机场名和用量，自动当统一出口', async () => {
    await A.createSub(lab.subUrl, '')
    const o = await overview()
    assert.equal(o.config.proxies[0].name, '测试机场')
    assert.equal(o.config.exit, o.config.proxies[0].id)
    assert.equal(o.nodes[o.config.exit].length, NODES.length + 1)
    assert.equal(o.config.proxies[0].usage.total, 107374182400)
    assert.ok(!JSON.stringify(o).includes('token=lab'), '订阅地址漏到页面了')
  })
  const sub = (await overview()).config.proxies[0].id
  await step('只测一个节点：好的有延迟，内核里能按名字找到它', async () => {
    await A.checkNow(sub, NODES[1])
    const node = (await overview()).nodes[sub].find((n) => n.name === NODES[1])
    assert.ok(node.ms > 0, JSON.stringify(node))
  })
  const files = ['a.exe', 'b.exe'].map((f) => path.join(data, f))
  for (const f of files) writeFileSync(f, '')
  await step('加两个程序：走订阅节点出去', async () => {
    await A.addPrograms({ items: files.map((exe, i) => ({ name: `程序${i}`, exe, cli: '' })), via: '' })
    await until('两个程序都通', async () => (await stateOf((await overview()).config.programs[0].id)) === 'on')
  })
  const [a, b] = (await overview()).config.programs
  await step('程序按 IP 连，代理那头收到的是域名', async () => {
    const r = await viaSocks(a.port, 'www.example.com')
    assert.ok(r?.includes(EXIT.node), String(r))
    assert.ok(
      lab.hops.some((h) => NODES.includes(h.hop) && h.to === 'www.example.com:80'),
      '节点没收到域名',
    )
  })
  await step('UDP 也从节点出去；测出来这条线路转 UDP', async () => {
    await until('测过 UDP', async () => (await overview()).config.proxies[0].udp === 'yes')
    assert.equal(await udpViaSocks(a.port), EXIT.node)
    assert.ok(lab.hops.some((h) => NODES.includes(h.hop) && h.net === 'udp'))
  })
  await step('试静态 IP：认出是 SOCKS5，账号不对时说清楚', async () => {
    const draft = {
      name: '',
      host: '127.0.0.1',
      port: lab.ports.static,
      user: USER,
      password: PASS,
      protocol: '',
      through: sub,
      exit: true,
    }
    const ok = await A.probe(draft)
    assert.equal(ok.ok, true, JSON.stringify(ok))
    assert.equal(ok.protocol, 'socks5')
    assert.equal(ok.exit.ip, EXIT.static)
    const bad = await A.probe({ ...draft, password: 'nope' })
    assert.equal(bad.ok, false)
    assert.match(bad.steps.at(-1).note, /账号或密码不对/)
  })
  await step('加静态 IP：两个程序都改从它出去，先经过节点；开着的旧连接断开重连', async () => {
    let old = 'open'
    void viaSocks(a.port, 'stream.example', { path: '/slow', timeoutMs: 60_000 }).then(() => (old = 'closed'))
    await sleep(500)
    assert.equal(old, 'open')
    await A.createStatic({
      name: '静态',
      host: '127.0.0.1',
      port: lab.ports.static,
      user: USER,
      password: PASS,
      protocol: 'socks5',
      through: sub,
      exit: true,
      programs: [],
    })
    // 旧连接还从原来的节点出去，网站会同时看到两个 IP
    await until('旧连接断开', () => old === 'closed', 4000)
    const id = (await overview()).config.exit
    await until('静态 IP 通', async () => (await overview()).proxies[id]?.exit?.ip === EXIT.static)
    lab.hops.length = 0
    const r = await viaSocks(a.port, 'static.example')
    assert.ok(r?.includes(EXIT.static), String(r))
    assert.ok(
      lab.hops.some((h) => NODES.includes(h.hop) && h.to === `127.0.0.1:${lab.ports.static}`),
      '没先经过节点',
    )
    assert.ok(lab.hops.some((h) => h.hop === 'static' && h.to === 'static.example:80'))
  })
  await step('UDP 也先经过节点再从静态 IP 出去；它不转 UDP 时认得出来', async () => {
    const seen = async () => (await overview()).config.proxies.find((p) => p.kind === 'static').udp
    await until('测过 UDP', async () => (await seen()) === 'yes')
    lab.hops.length = 0
    assert.equal(await udpViaSocks(a.port), EXIT.static)
    assert.ok(lab.hops.some((h) => NODES.includes(h.hop) && h.net === 'udp'))
    lab.noUdp.add('static')
    await A.checkNow((await overview()).config.exit)
    assert.equal(await seen(), 'no')
    lab.noUdp.clear()
    await A.checkNow((await overview()).config.exit)
    assert.equal(await seen(), 'yes')
  })
  const st = (await overview()).config.exit
  await step('关程序 A 的开关：A 断、开着的连接也断，B 照常', async () => {
    const long = viaSocks(a.port, 'slow.example', { path: '/slow', timeoutMs: 6000 })
    await sleep(600)
    const at = Date.now()
    await A.patchProgram(a.id, { enabled: false })
    await long
    assert.ok(Date.now() - at < 2500, `开着的连接 ${Date.now() - at} ms 才断`)
    await blocked(a.port)
    assert.equal(await udpViaSocks(a.port, { timeoutMs: 1500 }), null, '开关关了，UDP 还出得去')
    assert.equal(await stateOf(a.id), 'off')
    assert.ok((await viaSocks(b.port, 'b.example'))?.includes(EXIT.static))
    await A.patchProgram(a.id, { enabled: true })
    assert.ok((await viaSocks(a.port, 'a.example'))?.includes(EXIT.static))
  })
  await step('关静态 IP 的开关：两个都断，不会退回节点', async () => {
    await A.patchProxy(st, { enabled: false })
    await blocked(a.port)
    await blocked(b.port)
    assert.equal(await stateOf(a.id), 'poff')
    await A.patchProxy(st, { enabled: true })
  })
  await step('关订阅的开关：静态 IP 先经过它，也断', async () => {
    await until('恢复', async () => (await stateOf(a.id)) === 'on')
    await A.patchProxy(sub, { enabled: false })
    await blocked(a.port)
    assert.equal(await stateOf(a.id), 'poff')
    await A.patchProxy(sub, { enabled: true })
    await until('恢复', async () => (await stateOf(a.id)) === 'on')
  })
  await step('总开关：都断，再打开都通', async () => {
    await A.patchMain({ on: false })
    await blocked(a.port)
    await blocked(b.port)
    assert.equal(await stateOf(b.id), 'alloff')
    await A.patchMain({ on: true })
    assert.ok((await viaSocks(b.port, 'b2.example'))?.includes(EXIT.static))
  })
  if (service) {
    await step('关着 A 的开关重启电脑：内核照存着的起，A 还是关着、B 通；面板自己接回去，不用重新载入', async () => {
      await A.patchProgram(a.id, { enabled: false })
      await service.restart()
      const at = service.log.length
      assert.equal(await viaSocks(a.port, 'boot.example', { timeoutMs: 2000 }), null)
      assert.ok((await viaSocks(b.port, 'boot.example'))?.includes(EXIT.static))
      await until('面板接回去', async () => (await stateOf(b.id)) === 'on')
      assert.deepEqual(service.log.slice(at), [])
      await A.patchProgram(a.id, { enabled: true })
      assert.ok((await viaSocks(a.port, 'boot.example'))?.includes(EXIT.static))
    })
    await step('密码和口令不在面板的数据目录里明文躺着', async () => {
      const { execFileSync } = await import('node:child_process')
      const hit = (s) => {
        try {
          return execFileSync('grep', ['-rl', s, data, '--exclude-dir=svc-*'], { encoding: 'utf8' })
        } catch {
          return ''
        }
      }
      assert.equal(hit(service.saved().secret), '')
      assert.equal(hit(PASS), '')
    })
  }
  await step('静态 IP 断线：程序断网，页面写明原因；恢复后自动通', async () => {
    await lab.stop('static')
    await blocked(a.port)
    await A.checkNow(st)
    const o = await overview()
    assert.equal(o.programs[a.id].state, 'down')
    assert.equal(o.proxies[st].broken, 'static')
    assert.match(o.proxies[st].why, /静态 IP 连不上/)
    await lab.start('static')
    await until('自动恢复', async () => (await stateOf(a.id)) === 'on', 25_000)
    assert.equal((await overview()).proxies[st].downToday.times, 1)
  })
  await step('现在用的节点断了：自动换一个，程序照常', async () => {
    const node = (await overview()).proxies[sub].node
    assert.ok(NODES.includes(node), node)
    await lab.stop(node)
    await A.checkNow(st)
    const now = (await overview()).proxies[sub].node
    assert.notEqual(now, node)
    assert.ok((await viaSocks(a.port, 'switch.example'))?.includes(EXIT.static))
    await lab.start(node)
  })
  await step('节点全断：程序断网，说清楚是节点', async () => {
    for (const x of NODES) await lab.stop(x)
    await blocked(a.port)
    await A.checkNow(st)
    const o = await overview()
    assert.equal(o.programs[a.id].state, 'down')
    assert.equal(o.proxies[st].broken, 'node')
    for (const x of NODES) await lab.start(x)
    await until('恢复', async () => (await stateOf(a.id)) === 'on', 25_000)
  })
  await step('被拦下的和连过的都记在连接表里', async () => {
    const l = liveNow()
    assert.ok(
      l.blocked.some((x) => x.program === a.id && x.times > 0),
      JSON.stringify(l.blocked),
    )
    assert.ok(
      l.closed.some((x) => x.program === a.id && x.host.startsWith('static.example')),
      JSON.stringify(l.closed),
    )
  })
  await step('连点开关 20 次：最后是开就通，内核只有一个', async () => {
    await Promise.all(Array.from({ length: 20 }, (_, i) => A.patchProgram(a.id, { enabled: i % 2 === 1 })))
    assert.equal((await overview()).config.programs[0].enabled, true)
    assert.ok((await viaSocks(a.port, 'spam.example'))?.includes(EXIT.static))
  })
  await step('单独给 B 指定走订阅：B 从节点出去，A 还是静态 IP', async () => {
    await A.patchProgram(b.id, { via: sub })
    assert.ok((await viaSocks(b.port, 'via.example'))?.includes(EXIT.node))
    assert.ok((await viaSocks(a.port, 'via.example'))?.includes(EXIT.static))
  })
  await step('删掉订阅：B 没有出路、A 的静态 IP 也过不去，都断，不会直连', async () => {
    await A.removeProxy(sub)
    await blocked(b.port)
    await blocked(a.port)
    assert.equal(await stateOf(b.id), 'none')
  })
  await step('静态 IP 改成直接连：A 恢复', async () => {
    await A.patchProxy(st, { through: '' })
    await until('恢复', async () => (await stateOf(a.id)) === 'on', 25_000)
    assert.ok((await viaSocks(a.port, 'direct.example'))?.includes(EXIT.static))
  })
  await step('内核停了：连不上，不会直连', async () => {
    await stopKernel()
    await blocked(a.port)
    assert.equal(await stateOf(a.id), 'core')
  })
  console.log(`全部 ${n} 步通过`)
} catch (e) {
  console.error(`✗ 第 ${n + 1} 步没过\n`, e)
  process.exitCode = 1
} finally {
  await stopKernel()
  await (service && service.close())
  await lab.close()
  rmSync(data, { recursive: true, force: true })
  process.exit()
}
