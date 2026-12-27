/**
 * 「程序走代理」的本机假链路：假机场订阅、三个假节点、一个要账号密码的假静态 IP、一个假网站，每一跳都记下来。
 * 云端没有真的代理可用，界面检查、内核检查、Windows 真机检查都用它。
 *
 * forward: 'local' 时最后一跳都送到假网站（不用外网）；'real' 时真的连出去。
 */
import { createSocket } from 'node:dgram'
import { createServer as httpServer } from 'node:http'
import { connect, createServer } from 'node:net'

export const USER = 'labuser'
export const PASS = 'labpass'
export const NODES = ['🇭🇰 香港 01', '🇯🇵 日本 01', '🇸🇬 新加坡 01']
/** 假网站看到的「出口」：从节点出去和从静态 IP 出去不一样，才看得出走的是哪条 */
export const EXIT = { node: '198.51.100.20', static: '203.0.113.7' }

const listen = (s, port = 0) =>
  new Promise((ok, no) => {
    s.once('error', no)
    s.listen(port, '127.0.0.1', () => ok(s.address().port))
  })

/** 按需要的字节数读：socks 的握手一段段来 */
function reader(sock) {
  let buf = Buffer.alloc(0)
  let wake
  const on = (d) => {
    buf = Buffer.concat([buf, d])
    wake?.()
  }
  sock.on('data', on)
  sock.on('close', () => wake?.())
  return {
    async take(n) {
      while (buf.length < n) {
        if (sock.destroyed) throw new Error('closed')
        await new Promise((r) => (wake = r))
      }
      const out = buf.subarray(0, n)
      buf = buf.subarray(n)
      return out
    },
    rest() {
      sock.off('data', on)
      return buf
    },
  }
}

const bindUdp = () =>
  new Promise((ok, no) => {
    const s = createSocket('udp4')
    s.once('error', no)
    s.bind(0, '127.0.0.1', () => ok(s))
  })

/**
 * socks5 的 UDP 中转：客户端的包前面带着要去哪，去掉再送；回来的加上头送回去。
 * 控制连接断了就关。
 */
async function relayUdp(c, { route, onHop }) {
  const inner = await bindUdp()
  /** 每个目标一个出口，回来的包才知道是谁回的 */
  const outs = new Map()
  let client
  inner.on('message', async (m, from) => {
    client = from
    if (m[3] !== 1) return
    const host = [...m.subarray(4, 8)].join('.')
    const port = m.readUInt16BE(8)
    // 下一跳没给中转口（它不转 UDP），内核照样往 0 号端口发
    if (!port) return
    const key = `${host}:${port}`
    if (!outs.has(key)) {
      onHop(host, port, 'udp')
      outs.set(
        key,
        bindUdp().then((o) => {
          const head = m.subarray(0, 10)
          o.on('message', (back) => inner.send(Buffer.concat([head, back]), client.port, client.address))
          return o
        }),
      )
    }
    const to = route(host, port, 'udp')
    ;(await outs.get(key)).send(m.subarray(10), to.port, to.host)
  })
  c.on('close', async () => {
    inner.close()
    for (const o of outs.values()) (await o).close()
  })
  const { port } = inner.address()
  c.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, port >> 8, port & 255]))
}

/** 一个 socks5 服务端；route(host, port, net) 决定连到哪；udp() 说现在转不转 UDP */
function socks({ auth, route, onHop, udp }) {
  const live = new Set()
  const server = createServer(async (c) => {
    live.add(c)
    c.on('close', () => live.delete(c))
    c.on('error', () => {})
    const r = reader(c)
    try {
      const [, n] = await r.take(2)
      await r.take(n)
      if (auth) {
        c.write(Buffer.from([5, 2]))
        const [, ul] = await r.take(2)
        const u = (await r.take(ul)).toString()
        const [pl] = await r.take(1)
        const p = (await r.take(pl)).toString()
        const ok = u === auth.user && p === auth.pass
        c.write(Buffer.from([1, ok ? 0 : 1]))
        if (!ok) {
          onHop('auth-failed', 0)
          return c.end()
        }
      } else c.write(Buffer.from([5, 0]))
      const [, cmd, , type] = await r.take(4)
      let host
      if (type === 1) host = [...(await r.take(4))].join('.')
      else if (type === 3) host = (await r.take((await r.take(1))[0])).toString()
      else host = (await r.take(16)).toString('hex').replace(/(.{4})(?=.)/g, '$1:')
      const port = (await r.take(2)).readUInt16BE()
      if (cmd === 3 && udp()) return await relayUdp(c, { route, onHop })
      if (cmd !== 1) {
        c.write(Buffer.from([5, 7, 0, 1, 0, 0, 0, 0, 0, 0]))
        return c.end()
      }
      onHop(host, port)
      const to = route(host, port)
      const o = connect(to.port, to.host)
      live.add(o)
      o.on('close', () => (live.delete(o), c.destroy()))
      c.on('close', () => o.destroy())
      o.on('error', () => {
        if (!c.destroyed) c.end(Buffer.from([5, 5, 0, 1, 0, 0, 0, 0, 0, 0]))
      })
      o.on('connect', () => {
        c.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]))
        o.write(r.rest())
        c.pipe(o)
        o.pipe(c)
      })
    } catch {
      c.destroy()
    }
  })
  return { server, kill: () => live.forEach((s) => s.destroy()) }
}

export async function startLab({ forward = 'local' } = {}) {
  /** 每一跳：{ hop, to } */
  const hops = []
  const site = (exit) =>
    httpServer((q, s) => {
      const host = q.headers.host ?? ''
      hops.push({ hop: 'site', to: host + q.url, exit })
      // 晚几毫秒回：本机太快，内核量出来是 0 毫秒，它把 0 当成没测到，页面就一直没有延迟
      if (q.url === '/generate_204') return void setTimeout(() => s.writeHead(204).end(), 5)
      if (q.url === '/slow') {
        // 一直开着的连接：看关掉开关时断不断
        s.writeHead(200, { 'content-type': 'text/plain' })
        const t = setInterval(() => s.write('tick\n'), 200)
        q.socket.on('close', () => clearInterval(t))
        return
      }
      const body = JSON.stringify({ ip: exit, country: 'JP', city: exit === EXIT.static ? 'Tokyo' : 'Osaka' })
      s.writeHead(200, { 'content-type': 'application/json' }).end(body)
    })
  const sites = { node: site(EXIT.node), static: site(EXIT.static) }
  const sitePorts = { node: await listen(sites.node), static: await listen(sites.static) }

  // 假网站的 UDP 版：不管问什么都回自己是哪个出口。前两个字节照抄，检测的那个域名查询靠它对上
  const udpSite = async (exit) => {
    const s = await bindUdp()
    s.on('message', (m, from) => {
      hops.push({ hop: 'site', to: 'udp', exit })
      s.send(Buffer.concat([m.subarray(0, 2), Buffer.from([0x81, 0x80]), Buffer.from(exit)]), from.port, from.address)
    })
    return s
  }
  const udpSites = { node: await udpSite(EXIT.node), static: await udpSite(EXIT.static) }
  /** 哪些代理不转 UDP（真实的静态 IP 很多是这样） */
  const noUdp = new Set()

  const make = async (name, kind, auth, port) => {
    const s = socks({
      auth,
      udp: () => !noUdp.has(name),
      onHop: (host, p, net) => hops.push({ hop: name, to: p ? `${host}:${p}` : host, ...(net ? { net } : {}) }),
      route: (host, p, net) =>
        // 去静态 IP 的照走；到网站的最后一跳按模式送
        host === '127.0.0.1' || forward === 'real'
          ? { host, port: p }
          : { host: '127.0.0.1', port: net ? udpSites[kind].address().port : sitePorts[kind] },
    })
    return { ...s, port: await listen(s.server, port) }
  }
  const up = {}
  const ports = {}
  const start = async (name) => {
    if (up[name]) return
    const isStatic = name === 'static'
    up[name] = await make(name, isStatic ? 'static' : 'node', isStatic ? { user: USER, pass: PASS } : null, ports[name])
    ports[name] = up[name].port
  }
  const stop = async (name) => {
    const s = up[name]
    if (!s) return
    delete up[name]
    s.kill()
    await new Promise((r) => s.server.close(r))
  }
  for (const n of [...NODES, 'static']) await start(n)

  const sub = httpServer((q, s) => {
    if (!q.url.startsWith('/sub')) return void s.writeHead(404).end()
    const yaml = [
      'proxies:',
      `  - {name: "剩余流量：100 GB", type: socks5, server: 127.0.0.1, port: 9}`,
      ...NODES.map((n) => `  - {name: "${n}", type: socks5, server: 127.0.0.1, port: ${ports[n]}}`),
    ].join('\n')
    s.writeHead(200, {
      'subscription-userinfo': 'upload=1073741824; download=5368709120; total=107374182400; expire=1893456000',
      'profile-title': `base64:${Buffer.from('测试机场').toString('base64')}`,
    }).end(yaml)
  })
  const subPort = await listen(sub)
  return {
    hops,
    ports,
    sitePorts,
    subUrl: `http://127.0.0.1:${subPort}/sub?token=lab`,
    /** 检测用的地址：随便一个假域名，最后都落到假网站 */
    env: {
      AGENT_PANEL_APP_PROXY_TEST_URL: 'http://check.example/generate_204',
      AGENT_PANEL_APP_PROXY_IP_URL: 'http://ip.example/json',
      AGENT_PANEL_APP_PROXY_TEST_DNS: '9.9.9.9:53',
    },
    noUdp,
    start,
    stop,
    close: async () => {
      for (const n of Object.keys(up)) await stop(n)
      for (const s of Object.values(udpSites)) s.close()
      for (const s of [sites.node, sites.static, sub]) {
        s.closeAllConnections()
        s.close()
      }
    },
  }
}

/** 像接管组件那样，从程序自己的 socks 口出去发一个 http 请求；连不上返回 null。目标故意用 IP：程序自己解析过域名 */
export function viaSocks(port, host, { path = '/json', ip = '93.184.216.34', timeoutMs = 8000 } = {}) {
  return new Promise((resolve) => {
    const c = connect(port, '127.0.0.1')
    let text = ''
    let step = 0
    const done = (v) => {
      clearTimeout(timer)
      c.destroy()
      resolve(v)
    }
    const timer = setTimeout(() => done(text || null), timeoutMs)
    c.on('error', () => done(null))
    c.on('close', () => done(text || null))
    c.on('connect', () => c.write(Buffer.from([5, 1, 0])))
    c.on('data', (d) => {
      if (step === 0) {
        step = 1
        c.write(Buffer.from([5, 1, 0, 1, ...ip.split('.').map(Number), 0, 80]))
      } else if (step === 1) {
        if (d[1] !== 0) return done(null)
        step = 2
        c.write(`GET ${path} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`)
      } else text += d
    })
  })
}

/** 像接管组件那样从程序自己的 socks 口发 UDP；回来的内容里有出口的 IP，没回音返回 null */
export function udpViaSocks(port, { ip = '93.184.216.34', to = 3478, timeoutMs = 3000 } = {}) {
  return new Promise((resolve) => {
    const c = connect(port, '127.0.0.1')
    const u = createSocket('udp4')
    const done = (v) => {
      clearTimeout(timer)
      c.destroy()
      u.close()
      resolve(v)
    }
    const timer = setTimeout(() => done(null), timeoutMs)
    c.on('error', () => done(null))
    c.on('connect', () => c.write(Buffer.from([5, 1, 0])))
    let hello = true
    c.on('data', (d) => {
      if (hello) {
        hello = false
        return c.write(Buffer.from([5, 3, 0, 1, 0, 0, 0, 0, 0, 0]))
      }
      if (d[1] !== 0) return done(null)
      const head = Buffer.from([0, 0, 0, 1, ...ip.split('.').map(Number), to >> 8, to & 255])
      u.send(Buffer.concat([head, Buffer.from('hello')]), d.readUInt16BE(8), '127.0.0.1')
    })
    u.on('message', (m) => done(m.subarray(14).toString()))
  })
}
