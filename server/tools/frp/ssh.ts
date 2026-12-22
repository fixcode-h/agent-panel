/**
 * 登录云服务器（ssh2，用到时才加载）。
 *
 * - 认证：密码（记住的或这次带来的）或面板密钥（第一次部署时生成、公钥装进服务器）。
 * - 主机指纹：第一次连上时记下（SHA256:…），之后对不上直接拒绝，防止连到冒充的服务器把密码交出去。
 * - 非 root 用户的管理命令走 `sudo -S`，密码从标准输入给，不出现在命令行和服务器的进程列表里。
 */
import { createHash } from 'node:crypto'
import type { Client } from 'ssh2'
import { t } from '../../../shared/i18n.ts'
import { KEY_COMMENT } from '../../../shared/tools/frp/config.ts'
import type { FrpConfig } from '../../../shared/tools/frp/schema.ts'
import { patchConfig, putSecret, secret } from './store.ts'

export interface SshAuth {
  password: string
  privateKey: string
}

export interface SshConn {
  client: Client
  root: boolean
  password: string
  fingerprint: string
  newHostKey: boolean
}

/** 按配置的方式拿登录凭据：这次请求带的密码优先，其次记住的密码，再其次面板密钥 */
export async function resolveAuth(c: FrpConfig, given?: string): Promise<SshAuth> {
  const password = given || (c.auth === 'savedPassword' ? await secret('sshPassword') : '')
  const privateKey = c.auth === 'panelKey' ? await secret('sshPrivateKey') : ''
  if (!password && !privateKey)
    throw new Error(
      c.auth === 'panelKey'
        ? t('面板密钥丢了（本机加密区里没有）：输入一次服务器密码重新部署，会重新装一把密钥')
        : t('要登录服务器，请输入密码'),
    )
  return { password, privateKey }
}

export const fingerprintOf = (key: Buffer) =>
  `SHA256:${createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`

export class HostKeyChanged extends Error {
  constructor(
    public expected: string,
    public got: string,
  ) {
    super(
      t(
        '服务器的指纹变了（记下的是 {expected}，这次是 {got}）：服务器重装过系统，或者有人冒充这台服务器。确认是自己重装的，点「信任新指纹」再试。',
        { expected, got },
      ),
    )
  }
}

/** 把 SSH 的英文报错换成用户看得懂的原因（原文附在后面，不吞掉） */
export function sshError(e: Error, c: Pick<FrpConfig, 'host' | 'sshPort'>) {
  if (e instanceof HostKeyChanged) return e.message
  const m = e.message
  const where = { server: c.host, port: String(c.sshPort), msg: m }
  if (/authentication methods failed|All configured authentication/i.test(m))
    return t('SSH 登录失败：用户名或密码不对（{msg}）', where)
  if (/ETIMEDOUT|Timed out while waiting for handshake|EHOSTUNREACH/i.test(m))
    return t('连不上 {server}:{port}：请确认 IP 正确，并在阿里云安全组里放行 SSH 端口（{msg}）', where)
  if (/ECONNREFUSED/i.test(m)) return t('{server}:{port} 拒绝连接：SSH 端口不对或 sshd 没开（{msg}）', where)
  if (/ENOTFOUND|EAI_AGAIN/i.test(m)) return t('解析不了服务器地址 {server}：检查填的 IP 或域名（{msg}）', where)
  return m
}

/** 登录服务器；第一次见到的指纹记进配置 */
export async function connectSsh(c: FrpConfig, auth: SshAuth): Promise<SshConn> {
  // 用到时才加载 ssh2：它加载时会做平台相关的初始化，没必要拖慢面板启动
  const { default: ssh2 } = await import('ssh2')
  let seen = ''
  let mismatch: HostKeyChanged | undefined
  const client = await new Promise<Client>((resolve, reject) => {
    const cl = new ssh2.Client()
    cl.on('ready', () => resolve(cl))
    cl.on('error', (e) => reject(mismatch ?? e))
    cl.on('keyboard-interactive', (_n, _i, _l, prompts, finish) => finish(prompts.map(() => auth.password)))
    try {
      cl.connect({
        host: c.host,
        port: c.sshPort,
        username: c.sshUser,
        password: auth.password || undefined,
        privateKey: auth.privateKey || undefined,
        // 部分镜像只开了 keyboard-interactive：用同一个密码应答
        tryKeyboard: !!auth.password,
        readyTimeout: 20_000,
        hostVerifier: (key: Buffer) => {
          seen = fingerprintOf(key)
          if (c.hostKey && c.hostKey !== seen) {
            mismatch = new HostKeyChanged(c.hostKey, seen)
            return false
          }
          return true
        },
      })
    } catch (e) {
      reject(e as Error)
    }
  }).catch((e: Error) => {
    throw new Error(sshError(e, c))
  })
  const newHostKey = !c.hostKey
  if (newHostKey) await patchConfig((x) => (x.hostKey = seen))
  const conn: SshConn = { client, root: false, password: auth.password, fingerprint: seen, newHostKey }
  conn.root = (await run(conn, 'id -u')).out.trim() === '0'
  return conn
}

/** 在服务器上跑一条命令；stdin 写入 input。返回退出码和输出（最多 8000 字） */
/** 输出默认只留最后 8000 字（部署脚本的报错在末尾）；要读开头的（查 frps 状态）传更大的 keep */
export function run(conn: SshConn, cmd: string, input = '', keep = 8000) {
  return new Promise<{ code: number; out: string }>((resolve, reject) => {
    conn.client.exec(cmd, (err, stream) => {
      if (err) return reject(err)
      let out = ''
      stream.on('data', (b: Buffer) => (out += b.toString()))
      stream.stderr.on('data', (b: Buffer) => (out += b.toString()))
      stream.on('close', (code: number | null) => resolve({ code: code ?? -1, out: out.slice(-keep) }))
      stream.end(input)
    })
  })
}

/** 用管理员身份跑一段 bash 脚本：root 直接跑，否则 sudo（密码经标准输入第一行） */
export function runAsRoot(conn: SshConn, script: string, keep?: number) {
  if (conn.root) return run(conn, 'bash -s', script, keep)
  if (!conn.password) throw new Error(t('服务器用户不是 root，改服务器配置要用 sudo：请输入一次密码'))
  return run(conn, "sudo -S -p '' bash -s", `${conn.password}\n${script}`, keep)
}

export function upload(conn: SshConn, local: string, remote: string) {
  return new Promise<void>((resolve, reject) => {
    conn.client.sftp((err, sftp) => {
      if (err) return reject(err)
      sftp.fastPut(local, remote, (e) => {
        sftp.end()
        if (e) reject(e)
        else resolve()
      })
    })
  })
}

/** 生成面板密钥并装进服务器的 authorized_keys（已有就复用），私钥加密存本机 */
export async function installPanelKey(conn: SshConn) {
  const { utils } = await import('ssh2')
  let priv = await secret('sshPrivateKey')
  let pub = ''
  if (priv) {
    const parsed = utils.parseKey(priv)
    const k = Array.isArray(parsed) ? parsed[0] : parsed
    if (k && !(k instanceof Error)) pub = `${k.type} ${k.getPublicSSH().toString('base64')} ${KEY_COMMENT}`
  }
  if (!pub) {
    const pair = utils.generateKeyPairSync('ed25519', { comment: KEY_COMMENT })
    priv = pair.private
    pub = pair.public.trim()
  }
  const script = [
    'set -e',
    'mkdir -p ~/.ssh && chmod 700 ~/.ssh',
    'touch ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys',
    `grep -qF ${JSON.stringify(pub.split(' ')[1])} ~/.ssh/authorized_keys || echo ${JSON.stringify(pub)} >> ~/.ssh/authorized_keys`,
    'echo AGENT_PANEL_OK',
  ].join('\n')
  const r = await run(conn, 'bash -s', script)
  if (!r.out.includes('AGENT_PANEL_OK')) throw new Error(t('往服务器装面板密钥失败：{log}', { log: r.out.trim() }))
  await putSecret('sshPrivateKey', priv)
}

/** 从服务器上删掉面板密钥那一行，本机私钥一起清掉 */
export async function revokePanelKey(conn: SshConn) {
  await run(conn, `sed -i '/ ${KEY_COMMENT}$/d' ~/.ssh/authorized_keys 2>/dev/null || true`)
  await putSecret('sshPrivateKey', '')
}
