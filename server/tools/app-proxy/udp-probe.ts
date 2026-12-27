/** 试一条线路转不转 UDP：从检测入口（SOCKS5）发一个域名查询，有回音才算。代理软件说「支持」不算数，静态 IP 常常收下包就没下文了 */
import { randomBytes } from 'node:crypto'
import { createSocket } from 'node:dgram'
import { Socket } from 'node:net'
import { TEST_DNS } from './test-urls.ts'

/** 查 www.gstatic.com 的 A 记录：一个哪里都答得上来的域名 */
function query(id: Buffer) {
  const name = ['www', 'gstatic', 'com'].map((s) => Buffer.from([s.length, ...Buffer.from(s)]))
  return Buffer.concat([id, Buffer.from([1, 0, 0, 1, 0, 0, 0, 0, 0, 0]), ...name, Buffer.from([0, 0, 1, 0, 1])])
}

/** 要一个 UDP 中转口；返回它的端口，这条连接断了中转也就没了 */
function associate(s: Socket, port: number, signal: AbortSignal) {
  return new Promise<number>((resolve, reject) => {
    let buf = Buffer.alloc(0)
    let hello = true
    signal.addEventListener('abort', () => reject(new Error('timeout')), { once: true })
    s.on('error', reject)
    s.on('close', () => reject(new Error('closed')))
    s.on('data', (d: Buffer) => {
      buf = Buffer.concat([buf, d])
      if (hello && buf.length >= 2) {
        hello = false
        buf = buf.subarray(2)
        s.write(Buffer.from([5, 3, 0, 1, 0, 0, 0, 0, 0, 0]))
      }
      // 本机的入口，回的总是 IPv4 地址
      if (hello || buf.length < 10) return
      if (buf[1] === 0) resolve(buf.readUInt16BE(8))
      else reject(new Error(`socks ${buf[1]}`))
    })
    s.connect(port, '127.0.0.1', () => s.write(Buffer.from([5, 1, 0])))
  })
}

/** UDP 本来就会丢包：隔一秒多再发一遍，发三遍有一次有回音就算能转 */
export async function udpWorks(port: number, everyMs = 1300) {
  const signal = AbortSignal.timeout(everyMs * 3)
  const tcp = new Socket()
  const udp = createSocket('udp4')
  let again: NodeJS.Timeout | undefined
  try {
    const relay = await associate(tcp, port, signal)
    const id = randomBytes(2)
    return await new Promise<boolean>((resolve) => {
      signal.addEventListener('abort', () => resolve(false), { once: true })
      udp.on('error', () => resolve(false))
      // 回来的包前面有 10 个字节的来源地址，后面是原样的回答
      udp.on('message', (m) => m.length > 12 && m.subarray(10, 12).equals(id) && resolve(true))
      const send = () => {
        for (const to of TEST_DNS) {
          const [ip = '', dns = ''] = to.split(':')
          const head = Buffer.from([0, 0, 0, 1, ...ip.split('.').map(Number), Number(dns) >> 8, Number(dns) & 255])
          udp.send(Buffer.concat([head, query(id)]), relay, '127.0.0.1')
        }
      }
      send()
      again = setInterval(send, everyMs)
    })
  } catch {
    // 没连上、被拒绝都是「转不了」
    return false
  } finally {
    clearInterval(again)
    udp.close()
    tcp.destroy()
  }
}
