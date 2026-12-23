/**
 * 登录云服务器（ssh2，用到时才加载）。
 *
 * - 认证：密码（记住的或这次带来的）或面板密钥（第一次部署时生成、公钥装进服务器）。
 * - 主机指纹：第一次连上时记下（SHA256:…），之后对不上直接拒绝，防止连到冒充的服务器把密码交出去。
 * - 非 root 用户的管理命令走 sudo：免密的不送密码；要密码的走 `sudo -k -S`，密码从标准输入给，
 *   不出现在命令行和服务器的进程列表里。
 * - 不会一直等：命令、上传都有时限，连接每 10 秒问一声服务器还在不在；作业取消时连接直接断开。
 */
import { createHash } from 'node:crypto'
import { StringDecoder } from 'node:string_decoder'
import type { Client } from 'ssh2'
import { t } from '../../../shared/i18n.ts'
import { KEY_COMMENT } from '../../../shared/tools/frp/config.ts'
import type { FrpConfig } from '../../../shared/tools/frp/schema.ts'
import { newKeyPair } from './keygen.ts'
import { panelKey, patchConfig, putSecret, secret } from './store.ts'

export interface SshAuth {
  password: string
  privateKey: string
}

export interface SshConn {
  client: Client
  root: boolean
  /** 这个用户的 sudo 不要密码（云镜像自带的 ubuntu 这类用户） */
  sudoFree: boolean
  password: string
  fingerprint: string
  newHostKey: boolean
  /** 连接断了的原因；还连着是空串 */
  lost: () => string
  /** 断开连接并记下原因：之后在这条连接上做什么都报它 */
  drop: (why: string) => void
}

export interface ConnectOpts {
  /** 取消时断开连接，正在跑的命令和上传跟着失败 */
  signal?: AbortSignal
  /** 多久没收到服务器的数据就问一声（连着 3 次没回应就断开） */
  keepaliveMs?: number
}

/** 命令默认的时限：查状态、看系统这类几秒就该回来 */
const RUN_MS = 30_000
/** 装 frps 的脚本：重载 systemd、放行防火墙在慢机器上要一阵子 */
export const INSTALL_MS = 5 * 60_000
/** 上传多久没有一点进展算卡住 */
const UPLOAD_STALL_MS = 60_000
/**
 * 上传一次排进去几块（每块 32 KB），ssh2 默认 64 块：问服务器还在不在的那句话排在这些数据后面，
 * 上行只有几十 KB/s 时轮到它要半分多钟，明明还在传就被当成没回应断开了
 */
const UPLOAD_CHUNKS = 8
const KEEPALIVE_MS = 10_000
const KEEPALIVE_TRIES = 3

/** 按配置的方式拿登录凭据：这次请求带的密码优先，其次记住的密码，再其次面板密钥 */
export async function resolveAuth(c: FrpConfig, given?: string): Promise<SshAuth> {
  const password = given || (c.auth === 'savedPassword' ? await secret('sshPassword') : '')
  const { key: privateKey, bad } = c.auth === 'panelKey' ? await panelKey() : { key: '', bad: false }
  if (!password && !privateKey)
    throw new Error(
      c.auth !== 'panelKey'
        ? t('要登录服务器，请输入密码')
        : bad
          ? t(
              '本机存着的面板密钥是坏的，登不上服务器（旧版生成密钥时偶尔会写坏，现在生成后会核对）：输入一次服务器密码重新部署，会换一把新的',
            )
          : t('面板密钥丢了（本机加密区里没有）：输入一次服务器密码重新部署，会重新装一把密钥'),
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
export async function connectSsh(c: FrpConfig, auth: SshAuth, o: ConnectOpts = {}): Promise<SshConn> {
  // 用到时才加载 ssh2：它加载时会做平台相关的初始化，没必要拖慢面板启动
  const { default: ssh2 } = await import('ssh2')
  let seen = ''
  let mismatch: HostKeyChanged | undefined
  let lost = ''
  const keepaliveInterval = o.keepaliveMs ?? KEEPALIVE_MS
  const cl = new ssh2.Client()
  const drop = (why: string) => {
    lost ||= why
    cl.destroy()
  }
  await new Promise<void>((resolve, reject) => {
    const cancel = () => {
      drop(t('已取消'))
      reject(new Error(lost))
    }
    if (o.signal?.aborted) return cancel()
    o.signal?.addEventListener('abort', cancel, { once: true })
    cl.on('ready', () => resolve())
    cl.on('error', (e: Error & { level?: string }) => {
      lost ||=
        e.level === 'client-timeout'
          ? t('服务器 {n} 秒没有回应，连接断开了：检查网络后再试', {
              n: String(Math.round((keepaliveInterval * (KEEPALIVE_TRIES + 1)) / 1000)),
            })
          : t('和服务器的连接断开了（{msg}）', { msg: e.message })
      reject(mismatch ?? e)
    })
    cl.on('close', () => {
      lost ||= t('和服务器的连接断开了')
      o.signal?.removeEventListener('abort', cancel)
    })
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
        // 对方断电、断网时本机收不到任何通知，只等输出的连接会一直挂着
        keepaliveInterval,
        keepaliveCountMax: KEEPALIVE_TRIES,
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
  const conn: SshConn = {
    client: cl,
    root: false,
    sudoFree: false,
    password: auth.password,
    fingerprint: seen,
    newHostKey,
    lost: () => lost,
    drop,
  }
  try {
    if (newHostKey) await patchConfig((x) => (x.hostKey = seen))
    conn.root = (await run(conn, 'id -u')).out.trim() === '0'
    // -k：别的会话留下的凭据缓存不算免密，部署到一半缓存过期就跑不下去了
    if (!conn.root) conn.sudoFree = (await run(conn, 'sudo -k -n bash -c true')).code === 0
    return conn
  } catch (e) {
    // 连接还没交给调用方，没人会关
    cl.destroy()
    throw e
  }
}

export interface RunOpts {
  /** 写进标准输入的内容 */
  input?: string
  /** 输出只留最后多少字，默认 8000（部署脚本的报错在末尾）；要读开头的（查 frps 状态）传更大的 */
  keep?: number
  /** 这么久没跑完就断开连接、报错，默认 30 秒 */
  timeoutMs?: number
}

/** 登录密码换成 ***。三个字以内的不换：遮不住什么，反而会把 `BIN=1` 这类要解析的输出改坏 */
const hide = (conn: SshConn, text: string) => (conn.password.length > 3 ? text.replaceAll(conn.password, '***') : text)

/**
 * 用这条连接做一件事，ms 内没有结束（或 alive 续上）就断开连接、报 late。
 * 连接中途断了、作业取消了，报的是断开的原因，不是 ssh2 那句「No response from server」
 */
function bounded<T>(
  conn: SshConn,
  ms: number,
  late: () => string,
  start: (done: { resolve: (v: T) => void; reject: (e: Error) => void }, alive: () => void) => void,
) {
  return new Promise<T>((resolve, reject) => {
    let timer: NodeJS.Timeout | undefined
    const stop = () => {
      clearTimeout(timer)
      conn.client.off('close', gone)
    }
    const fail = (e: Error) => {
      stop()
      reject(conn.lost() ? new Error(conn.lost()) : e)
    }
    const gone = () => fail(new Error(t('和服务器的连接断开了')))
    const arm = () => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        stop()
        conn.drop(late())
        reject(new Error(conn.lost()))
      }, ms)
    }
    arm()
    conn.client.on('close', gone)
    try {
      start({ resolve: (v) => (stop(), resolve(v)), reject: fail }, arm)
    } catch (e) {
      fail(e as Error)
    }
  })
}

/** 在服务器上跑一条命令，返回退出码和输出（标准输出和报错混在一起） */
export function run(conn: SshConn, cmd: string, o: RunOpts = {}) {
  const ms = o.timeoutMs ?? RUN_MS
  const late = () =>
    t('服务器 {n} 秒没有做完这一步，已经断开：可能是网络断了或服务器卡住了，过一会儿再试', {
      n: String(Math.round(ms / 1000)),
    })
  return bounded<{ code: number; out: string }>(conn, ms, late, ({ resolve, reject }) => {
    conn.client.exec(cmd, (err, stream) => {
      if (err) return reject(err)
      let out = ''
      for (const s of [stream, stream.stderr]) {
        // 一个字的几个字节可能分两段到，按段转会变成乱码
        const dec = new StringDecoder('utf8')
        s.on('data', (b: Buffer) => (out += dec.write(b)))
      }
      stream.on('close', (code: number | null) =>
        // 全收完再遮、遮完再截：密码可能分几段到，先截会剩下半截
        resolve({ code: code ?? -1, out: hide(conn, out).slice(-(o.keep ?? 8000)) }),
      )
      stream.end(o.input ?? '')
    })
  })
}

/** 标准输入里这一行之后才是要跑的脚本 */
const SCRIPT_MARK = 'AGENT_PANEL_SCRIPT'
/** 丢掉标记之前的内容再交给 bash：万一 sudo 没读走密码，它也只是被丢掉，不会当成命令跑 */
const SKIP_TO_SCRIPT = `bash -c 'while IFS= read -r l; do [ "$l" = ${SCRIPT_MARK} ] && exec bash -s; done; exit 1'`

/** 用管理员身份跑一段 bash 脚本：root 直接跑，免密 sudo 不送密码，要密码的经标准输入第一行给 */
export async function runAsRoot(conn: SshConn, script: string, o: Omit<RunOpts, 'input'> = {}) {
  if (conn.root) return run(conn, 'bash -s', { ...o, input: script })
  if (conn.sudoFree) return run(conn, 'sudo -n bash -s', { ...o, input: script })
  if (!conn.password) throw new Error(t('服务器用户不是 root，改服务器配置要用 sudo：请输入一次密码'))
  // -k：不用同一连接里上一次留下的凭据缓存，有缓存时 sudo 不读密码
  return run(conn, `sudo -k -S -p '' ${SKIP_TO_SCRIPT}`, {
    ...o,
    input: `${conn.password}\n${SCRIPT_MARK}\n${script}`,
  })
}

export function upload(conn: SshConn, local: string, remote: string) {
  const late = () => t('上传 {n} 秒没有进展，已经断开：检查网络后再试', { n: String(UPLOAD_STALL_MS / 1000) })
  return bounded<void>(conn, UPLOAD_STALL_MS, late, ({ resolve, reject }, alive) => {
    conn.client.sftp((err, sftp) => {
      if (err) return reject(err)
      sftp.fastPut(local, remote, { concurrency: UPLOAD_CHUNKS, step: alive }, (e) => {
        sftp.end()
        if (e) reject(e)
        else resolve()
      })
    })
  })
}

/** 生成面板密钥并装进服务器的 authorized_keys（已有就复用），私钥加密存本机 */
export async function installPanelKey(conn: SshConn) {
  // 只能从 default 取：直接跑源码时 utils 不在具名导出里，取出来是 undefined（打包后的单文件里两种都有）
  const { default: ssh2 } = await import('ssh2')
  // 存着的是坏的就当没有，下面换一把
  let { key: priv } = await panelKey()
  let pub = ''
  if (priv) {
    const parsed = ssh2.utils.parseKey(priv)
    const k = Array.isArray(parsed) ? parsed[0] : parsed
    if (k && !(k instanceof Error)) pub = `${k.type} ${k.getPublicSSH().toString('base64')} ${KEY_COMMENT}`
  }
  if (!pub) {
    const pair = await newKeyPair(KEY_COMMENT)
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
  const r = await run(conn, 'bash -s', { input: script })
  if (!r.out.includes('AGENT_PANEL_OK')) throw new Error(t('往服务器装面板密钥失败：{log}', { log: r.out.trim() }))
  await putSecret('sshPrivateKey', priv)
}

/** 从服务器上删掉面板密钥那一行，本机私钥一起清掉 */
export async function revokePanelKey(conn: SshConn) {
  await run(conn, `sed -i '/ ${KEY_COMMENT}$/d' ~/.ssh/authorized_keys 2>/dev/null || true`)
  await putSecret('sshPrivateKey', '')
}
