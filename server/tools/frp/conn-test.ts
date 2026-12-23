/**
 * 连通测试：本机远程桌面 → SSH 登录服务器、frps 在不在听 → 本机连服务器 frpc 端口 → frpc 登录 → 经公网端口打到远程桌面。
 * 按顺序测，断了就停在那一段，说清楚该去查什么。服务器自己在听、外面连不进去 = 安全组没放行（阿里云最常见）。
 */
import { connect } from 'node:net'
import { t } from '../../../shared/i18n.ts'
import { REMOTE_SERVICE, configError, rdpMapping } from '../../../shared/tools/frp/config.ts'
import type { FrpConfig } from '../../../shared/tools/frp/schema.ts'
import type { ToolStep } from '../../../shared/tools/step-job.ts'
import { connectSsh, resolveAuth, run } from './ssh.ts'
import { frpc } from './state.ts'
import { loadConfig } from './store.ts'

/** TCP 连一下（可选发一段数据等回应），返回耗时；失败抛带 code 的错误 */
export function tcpPing(host: string, port: number, timeoutMs = 5000, hello?: Buffer) {
  const started = Date.now()
  return new Promise<{ ms: number; reply?: Buffer }>((resolve, reject) => {
    const sock = connect({ host, port })
    const done = (e?: Error, reply?: Buffer) => {
      sock.destroy()
      if (e) reject(e)
      else resolve({ ms: Date.now() - started, reply })
    }
    sock.setTimeout(timeoutMs, () => done(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })))
    sock.once('connect', () => {
      if (!hello) return done()
      sock.write(hello)
    })
    sock.once('data', (b) => done(undefined, Buffer.from(b)))
    sock.once('close', () => done(Object.assign(new Error('closed'), { code: 'ECONNRESET' })))
    sock.once('error', (e) => done(e))
  })
}

/** RDP 的 X.224 连接请求（带协商 TLS / CredSSP）：远程桌面会回一个以 0x03 开头的 TPKT 包 */
export const RDP_HELLO = Buffer.from('030000130ee000000000000100080003000000', 'hex')

const codeOf = (e: unknown) => (e as NodeJS.ErrnoException).code ?? (e as Error).message

export async function connTest(password?: string): Promise<ToolStep[]> {
  const c = await loadConfig()
  const rdp = rdpMapping(c)
  const steps: ToolStep[] = [
    { id: 'config', title: t('配置'), state: 'wait', detail: '' },
    { id: 'local', title: t('本机远程桌面在听'), state: 'wait', detail: '' },
    { id: 'ssh', title: t('SSH 登录服务器，frps 在运行'), state: 'wait', detail: '' },
    {
      id: 'bind',
      title: t('从本机连服务器 frpc 端口 {port}', { port: String(c.bindPort) }),
      state: 'wait',
      detail: '',
    },
    { id: 'frpc', title: t('本机 frpc 登录 frps'), state: 'wait', detail: '' },
    {
      id: 'public',
      title: t('经公网端口 {port} 打到本机远程桌面', { port: String(rdp?.remotePort ?? '') }),
      state: 'wait',
      detail: '',
    },
  ]
  const [config, local, ssh, bind, client, pub] = steps
  const stop = () => steps
  // 不看面板有没有记下部署过：服务器上有没有 frps 由下面「连接端口」这步实测
  const err = configError(c)
  if (err) {
    config.state = 'fail'
    config.detail = err
    return stop()
  }
  config.state = 'ok'
  config.detail = `${c.host}:${c.bindPort}`

  if (!rdp) {
    local.state = 'skip'
    local.detail = t('没有远程桌面映射')
  } else
    try {
      local.detail = t('{ms} 毫秒', { ms: String((await tcpPing(rdp.localIP, rdp.localPort, 2000)).ms) })
      local.state = 'ok'
    } catch {
      local.state = 'fail'
      local.detail = `${rdp.localIP}:${rdp.localPort}`
      local.hint = t('本机远程桌面没开：看下面的「本机远程桌面检查」，在系统设置里打开远程桌面')
      return stop()
    }

  const listening = await serverSide(c, password, ssh)

  try {
    bind.detail = t('{ms} 毫秒', { ms: String((await tcpPing(c.host, c.bindPort)).ms) })
    bind.state = 'ok'
  } catch (e) {
    bind.state = 'fail'
    bind.detail = codeOf(e)
    bind.hint = bindHint(codeOf(e), c, listening)
    return stop()
  }

  client.state = frpc.state === 'running' ? 'ok' : 'fail'
  client.detail = frpc.state === 'running' ? t('已连上') : frpc.error || t('frpc 没在运行：点「启动」')
  if (client.state === 'fail') return stop()

  if (!rdp) {
    pub.state = 'skip'
    return stop()
  }
  try {
    const r = await tcpPing(c.host, rdp.remotePort, 6000, RDP_HELLO)
    pub.state = r.reply?.[0] === 0x03 ? 'ok' : 'fail'
    pub.detail =
      pub.state === 'ok' ? t('{ms} 毫秒，远程桌面有回应', { ms: String(r.ms) }) : t('端口通了，但回的不是远程桌面')
  } catch (e) {
    pub.state = 'fail'
    pub.detail = codeOf(e)
    pub.hint =
      codeOf(e) === 'ETIMEDOUT'
        ? t('公网端口 {port} 超时：阿里云安全组要放行 TCP {port}（授权对象要包含本机的公网 IP 才能在这里测通）', {
            port: String(rdp.remotePort),
          })
        : t('连上了但被断开：frpc 连不上本机远程桌面，或者映射没开好，看上面的映射状态')
  }
  return stop()
}

/** SSH 上去看 frps：没保存密码又没给时跳过，不当失败。返回服务器上是不是在听 frpc 端口 */
async function serverSide(c: FrpConfig, password: string | undefined, s: ToolStep): Promise<boolean | undefined> {
  let auth
  try {
    auth = await resolveAuth(c, password)
  } catch {
    s.state = 'skip'
    s.detail = t('没保存密码，跳过（要测这一段请输入密码）')
    return undefined
  }
  try {
    const conn = await connectSsh(c, auth)
    try {
      const r = await run(
        conn,
        `systemctl is-active ${REMOTE_SERVICE} 2>/dev/null; ss -ltnH "sport = :${c.bindPort}" 2>/dev/null | head -1`,
      )
      const [active = '', listen = ''] = r.out.split('\n')
      const ok = active.trim() === 'active'
      s.state = ok ? 'ok' : 'fail'
      s.detail = ok ? t('frps 在运行') : t('frps 没在运行（{state}）', { state: active.trim() || '?' })
      if (!ok) s.hint = t('点「同步参数」重新装一遍，或在服务器上看 journalctl -u {svc}', { svc: REMOTE_SERVICE })
      return ok && !!listen.trim()
    } finally {
      conn.client.end()
    }
  } catch (e) {
    s.state = 'fail'
    s.detail = (e as Error).message
    return undefined
  }
}

function bindHint(code: string, c: FrpConfig, listening: boolean | undefined) {
  const port = String(c.bindPort)
  if (code === 'ETIMEDOUT')
    return listening
      ? t(
          '服务器自己在听、外面连不进去：是阿里云安全组没放行 TCP {port}。填了 AccessKey 可以点「自动放行」，或在控制台「安全组 → 入方向」手动添加。',
          { port },
        )
      : t('连接 {port} 超时：阿里云安全组没放行 TCP {port}，或者 frps 没在运行。', { port })
  if (code === 'ECONNREFUSED')
    return t('服务器上 {port} 端口没有程序在听：frps 没在运行，点「同步参数」重新装一遍。', { port })
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return t('解析不了服务器地址：检查填的 IP 或域名。')
  return t('连不上：{code}', { code })
}
