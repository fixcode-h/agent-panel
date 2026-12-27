/**
 * 在 Windows 真机检查里扮演「名单里的程序」（node.exe 换个名字来跑它）：往一个真实的公网地址发请求，看回来的是谁。
 * 走着代理时最后一跳是本机的假网站，回来的是它的内容；直接连出去的话回来的是真网站的。只用 Node 自带模块。
 *
 *   loop <间隔毫秒>        一直发，每条结果一行 JSON
 *   once                  发一次
 *   child <程序>          让另一个程序发一次（看子程序跟不跟着走）
 *   hold                  开一条一直有数据的连接，断了就退出
 *   udp                   往公网发一个 UDP（对时服务），看是谁回的
 *   udpfree               一样，换一个地址：没进名单的程序用，数网卡上的包时不混在一起
 *   udploop <间隔毫秒>     一直发 UDP，每次换一个新的本机端口，每条结果一行 JSON
 *   udpburst <条数> <毫秒> 每条一个新的本机端口，发完过这么久就关：不等回音，看代理那头收到几条
 *   tcp <端口>            连本机的一个端口
 */
import { spawnSync } from 'node:child_process'
import { createSocket } from 'node:dgram'
import { connect } from 'node:net'
import { fileURLToPath } from 'node:url'

const TARGET = '1.1.1.1'
const FAKE = /"ip":"(203\.0\.113\.7|198\.51\.100\.20)"/
const FAKE_IP = /203\.0\.113\.7|198\.51\.100\.20/
const say = (o) => process.stdout.write(`${JSON.stringify(o)}\n`)

/** 一次请求：proxy 从代理出去了，direct 直接连出去了，blocked 没连上 */
function ask() {
  const t = Date.now()
  return new Promise((resolve) => {
    const c = connect(80, TARGET)
    let text = ''
    let why = ''
    let done = false
    const end = () => {
      if (done) return
      done = true
      clearTimeout(timer)
      c.destroy()
      const r = FAKE.test(text) ? 'proxy' : text ? 'direct' : 'blocked'
      resolve({ t, ms: Date.now() - t, r, ...(r === 'direct' ? { text: text.slice(0, 80) } : { why }) })
    }
    const timer = setTimeout(() => ((why = 'timeout'), end()), 3000)
    c.on('error', (e) => ((why = e.code ?? e.message), end()))
    c.on('close', end)
    c.on('connect', () => c.write('GET /json HTTP/1.1\r\nHost: leak.example\r\nConnection: close\r\n\r\n'))
    c.on('data', (d) => {
      text += d
    })
  })
}

function hold() {
  const c = connect(80, TARGET, () => c.write('GET /slow HTTP/1.1\r\nHost: hold.example\r\n\r\n'))
  let first = true
  c.on('data', () => first && ((first = false), say({ held: true })))
  c.on('error', () => {})
  c.on('close', () => {
    say({ closed: Date.now() })
    process.exit(0)
  })
}

/** 一次对时请求。time.cloudflare.com 的地址，写死免得还要查域名 */
const NTP = ['162.159.200.1', '162.159.200.123']
const ntp = () => Buffer.concat([Buffer.from([0x1b]), Buffer.alloc(47)])

/** 和 ask() 一样分三种。直接出去的话回来的是真的对时结果 */
function askUdp(servers) {
  const t = Date.now()
  return new Promise((resolve) => {
    const s = createSocket('udp4')
    let done = false
    const end = (r, why = '') => {
      if (done) return
      done = true
      clearTimeout(timer)
      s.close()
      resolve({ t, ms: Date.now() - t, r, why })
    }
    const timer = setTimeout(() => end('blocked', 'timeout'), 3000)
    s.on('message', (m) => end(FAKE_IP.test(m.toString('latin1')) ? 'proxy' : 'direct'))
    s.on('error', (e) => end('blocked', e.code))
    for (const ip of servers) s.send(ntp(), 123, ip, (e) => e && end('blocked', e.code))
  })
}

async function udpBurst(n, holdMs) {
  const all = []
  for (let i = 0; i < n; i++) {
    const s = createSocket('udp4')
    all.push(
      new Promise((r) =>
        s.send(ntp(), 123, NTP[0], () => {
          const end = () => r(s.close())
          if (holdMs) setTimeout(end, holdMs)
          else end()
        }),
      ),
    )
    await new Promise((r) => setTimeout(r, 5))
  }
  await Promise.all(all)
}

function tcp(port) {
  const c = connect(port, '127.0.0.1', () => {
    say({ r: 'open' })
    process.exit(0)
  })
  c.on('error', (e) => {
    say({ r: 'blocked', why: e.code })
    process.exit(0)
  })
}

const [mode, arg, arg2] = process.argv.slice(2)
if (mode === 'loop' || mode === 'udploop') {
  const one = mode === 'loop' ? ask : () => askUdp(NTP.slice(0, 1))
  setInterval(() => void one().then(say), Number(arg))
  // 主脚本没了就跟着退出
  process.stdin.on('end', () => process.exit(0)).resume()
} else if (mode === 'once') say(await ask())
else if (mode === 'child') {
  const r = spawnSync(arg, [fileURLToPath(import.meta.url), 'once'], { encoding: 'utf8' })
  process.stdout.write(r.stdout || `${JSON.stringify({ r: 'error', why: r.stderr || String(r.error) })}\n`)
} else if (mode === 'hold') hold()
else if (mode === 'udp') say(await askUdp(NTP.slice(0, 1)))
else if (mode === 'udpfree') say(await askUdp(NTP.slice(1)))
else if (mode === 'udpburst') say({ sent: (await udpBurst(Number(arg), Number(arg2)), Number(arg)) })
else if (mode === 'tcp') tcp(Number(arg))
