/**
 * 服务器上 frps 的情况和操作（用户 2026-12-11：「能看到 frps 的状态、可以刷新，支持重启、更新等操作」）。
 * 每次都是登录服务器现查：systemd 的状态、版本记录、连接端口有没有在听、最近的服务日志。
 * 查到装着面板的 frps 而配置里没记部署（换过地址、在别的电脑上部署过），顺手记上，页面就显示「重新部署」而不是「部署到服务器」。
 */
import { t } from '../../../shared/i18n.ts'
import {
  REMOTE_BIN,
  REMOTE_DIR,
  REMOTE_SERVICE,
  configError,
  frpsDiff,
  parseFrpsToml,
} from '../../../shared/tools/frp/config.ts'
import type { FrpConfig, FrpsAction, FrpsStatus } from '../../../shared/tools/frp/schema.ts'
import { log } from '../../log.ts'
import { frpcRunning, restartFrpc } from './frpc.ts'
import { connectSsh, resolveAuth, runAsRoot, type SshConn } from './ssh.ts'
import { setFrpsStatus } from './state.ts'
import { ensureToken, loadConfig, patchConfig, putSecret } from './store.ts'

const LOG_MARK = 'AGENT_PANEL_LOG'
const CONF_MARK = 'AGENT_PANEL_CONF'
const STATE_MARK = 'AGENT_PANEL_STATE'
/** 查状态的输出留多少字：40 行日志每行最多 300 字，加配置原文，留足 */
const STATUS_KEEP = 200_000

/** 服务器上跑的查询脚本：一行一个 键=值，最后是日志 */
export function statusScript(bindPort: number) {
  return [
    `test -x ${REMOTE_BIN} && echo BIN=1 || echo BIN=0`,
    `echo "VER=$(cat ${REMOTE_DIR}/version 2>/dev/null)"`,
    `echo "ACTIVE=$(systemctl is-active ${REMOTE_SERVICE} 2>/dev/null)"`,
    `echo "ENABLED=$(systemctl is-enabled ${REMOTE_SERVICE} 2>/dev/null)"`,
    `echo "SINCE=$(systemctl show ${REMOTE_SERVICE} -p ActiveEnterTimestamp --value 2>/dev/null)"`,
    `echo "MEM=$(systemctl show ${REMOTE_SERVICE} -p MemoryCurrent --value 2>/dev/null)"`,
    `(ss -ltnH "sport = :${bindPort}" 2>/dev/null | grep -q .) && echo LISTEN=1 || echo LISTEN=0`,
    'echo "UNAME=$(uname -m)"',
    'echo "OS=$( (. /etc/os-release 2>/dev/null && echo "$PRETTY_NAME") || uname -s)"',
    // 服务器上的配置读回来和本机参数比对（令牌只在面板服务端比，不回网页）
    `echo ${CONF_MARK}`,
    `cat ${REMOTE_DIR}/frps.toml 2>/dev/null || true`,
    `echo ${LOG_MARK}`,
    // 日志行可能很长（frps 打出的连接信息），截到 300 字，整份输出不至于太大
    `journalctl -u ${REMOTE_SERVICE} -n 40 --no-pager -o short-iso 2>/dev/null | cut -c1-300 || true`,
  ].join('\n')
}

const EMPTY: FrpsStatus = {
  checkedAt: 0,
  error: '',
  installed: false,
  version: '',
  active: '',
  enabled: false,
  since: '',
  memory: 0,
  listening: false,
  stale: [],
  os: '',
  arch: '',
  log: [],
}

/** 查询脚本输出里服务器上的 frps.toml 原文 */
export function confText(out: string) {
  const ci = out.indexOf(CONF_MARK)
  if (ci < 0) return ''
  const i = out.indexOf(LOG_MARK, ci)
  return out.slice(ci + CONF_MARK.length, i >= 0 ? i : undefined).trim()
}

/** 解析查询脚本的输出 */
export function parseStatus(out: string, now = Date.now()): FrpsStatus {
  const i = out.indexOf(LOG_MARK)
  const ci = out.indexOf(CONF_MARK)
  const head = ci >= 0 ? out.slice(0, ci) : i >= 0 ? out.slice(0, i) : out
  const kv = new Map<string, string>()
  for (const line of head.split('\n')) {
    const m = /^([A-Z]+)=(.*)$/.exec(line.trim())
    if (m) kv.set(m[1], m[2].trim())
  }
  // 没有 BIN= 这一行说明输出不完整（被截断、脚本没跑完）：当成查不到，不能当成「没装」去清部署记录
  if (!kv.has('BIN')) return { ...EMPTY, checkedAt: now, error: t('服务器返回的状态不完整，点刷新再查一次') }
  const version = kv.get('VER') ?? ''
  const installed = kv.get('BIN') === '1' && !!version
  const mem = Number(kv.get('MEM'))
  const active = installed ? kv.get('ACTIVE') || 'unknown' : ''
  return {
    checkedAt: now,
    error: '',
    installed,
    version: installed ? version : '',
    active,
    enabled: kv.get('ENABLED') === 'enabled',
    since: active === 'active' && kv.get('SINCE') && kv.get('SINCE') !== 'n/a' ? kv.get('SINCE')! : '',
    // MemoryCurrent 没开内存统计时是一个特别大的数（UINT64_MAX）
    memory: Number.isFinite(mem) && mem > 0 && mem < 2 ** 50 ? mem : 0,
    listening: kv.get('LISTEN') === '1',
    stale: [],
    os: kv.get('OS') ?? '',
    arch: kv.get('UNAME') ?? '',
    log:
      i >= 0
        ? out
            .slice(i + LOG_MARK.length)
            .split('\n')
            .map((l) => l.trimEnd())
            .filter((l) => l && !/^-- (No entries|Logs begin)/.test(l))
            .slice(-40)
        : [],
  }
}

/** 查到的和配置里记的部署对不上时改配置：装着就记上版本，没装（服务器重装过）就清掉 */
async function syncDeployed(c: FrpConfig, s: FrpsStatus) {
  if (s.installed && (c.deployed.version !== s.version || !c.deployed.arch)) {
    await patchConfig((x) => {
      x.deployed = { version: s.version, arch: s.arch, os: s.os, at: x.deployed.at ?? Date.now() }
    })
    log.info('frp', '服务器上已经装着 frps，记为已部署', { version: s.version })
  } else if (!s.installed && c.deployed.version) {
    await patchConfig((x) => {
      x.deployed = {}
    })
    log.info('frp', '服务器上没有面板装的 frps，清掉部署记录')
  }
}

async function withConn<T>(password: string | undefined, fn: (conn: SshConn, c: FrpConfig) => Promise<T>) {
  const c = await loadConfig()
  const err = configError(c)
  if (err) throw new Error(err)
  const conn = await connectSsh(c, await resolveAuth(c, password))
  try {
    if (password && c.auth === 'savedPassword') await putSecret('sshPassword', password)
    return await fn(conn, c)
  } finally {
    conn.client.end()
  }
}

async function readStatus(conn: SshConn, c: FrpConfig) {
  // 状态在输出开头：不能用默认的「只留最后 8000 字」，日志一长 BIN= / VER= 就被截掉、误判成没装
  // （用户 2026-12-22：服务器装着 frps 还显示「部署到服务器」，还把部署记录清掉了）
  const r = await runAsRoot(conn, statusScript(c.bindPort), { keep: STATUS_KEEP })
  const s = parseStatus(r.out)
  // 改了端口、TLS、令牌没同步时提示：以前只写在参数卡片的说明里，用户不知道服务器上是不是旧的
  if (s.installed)
    s.stale = frpsDiff(c, await ensureToken(), { text: confText(r.out), version: s.version })
      .rows.filter((x) => x.changed && x.key !== 'version')
      .map((x) => x.key)
  if (!s.error) await syncDeployed(c, s)
  setFrpsStatus(s)
  return s
}

/**
 * 登录服务器查 frps；登录不上时把原因记在状态的 error 上返回（卡片上显示「查不到」和原因），不当接口错误：
 * 查不到本身就是要显示的状态，抛出去页面还会再弹一条重复的报错
 */
export async function checkFrps(password?: string): Promise<FrpsStatus> {
  try {
    return await withConn(password, readStatus)
  } catch (e) {
    const msg = (e as Error).message
    const s: FrpsStatus = { ...EMPTY, checkedAt: Date.now(), error: msg }
    setFrpsStatus(s)
    return s
  }
}

/**
 * 服务器上跑的动作脚本：成了退出码是 0，没成就给出现在的状态和最近几行服务日志。
 * 不能只看 systemctl 的退出码：装的服务是 simple 类型，进程一起来就算成功，
 * 配置写错、端口被占随后就退出的它不管，所以等一秒再看是不是真的在跑
 */
export function actionScript(action: FrpsAction) {
  // 停的时候被强杀的服务会记成 failed，也是停了
  const want = action === 'stop' ? 'inactive|failed|unknown' : 'active'
  return [
    `systemctl ${action} ${REMOTE_SERVICE} 2>&1`,
    'c=$?',
    'sleep 1',
    `s=$(systemctl is-active ${REMOTE_SERVICE} 2>/dev/null)`,
    `case "$s" in ${want}) [ $c = 0 ] && exit 0 ;; esac`,
    `echo "${STATE_MARK} \${s:-?}"`,
    `journalctl -u ${REMOTE_SERVICE} -n 8 --no-pager -o cat 2>/dev/null | cut -c1-300`,
    '[ $c = 0 ] && exit 4; exit $c',
  ].join('\n')
}

/** 动作没成时给用户看的话：服务器自己的说法 + 现在的状态 + 最近几行日志 */
function actionError(action: FrpsAction, out: string) {
  const name = { restart: t('重启'), stop: t('停止'), start: t('启动') }[action]
  const text = (x: string) => x.trim().slice(-600)
  const [said = '', rest] = out.split(STATE_MARK)
  // 没跑到查状态那一步：sudo 密码不对这类，只有它自己的话
  if (rest === undefined) return t('{action} frps 失败：{log}', { action: name, log: text(said) })
  const [state = '', ...log] = rest.trim().split('\n')
  return t('{action} frps 没有成功，服务器上现在是 {state}：{log}', {
    action: name,
    state,
    log: `\n${text(`${said.trim()}\n${log.join('\n')}`)}`,
  })
}

/** systemctl 会一直等到服务起停完，停不下来的要等到 systemd 强杀（默认 90 秒） */
const ACTION_MS = 2 * 60_000

/** 重启 / 停止 / 启动服务器上的 frps，做完再查一遍 */
export async function frpsAction(action: FrpsAction, password?: string): Promise<FrpsStatus> {
  return withConn(password, async (conn, c) => {
    const r = await runAsRoot(conn, actionScript(action), { timeoutMs: ACTION_MS })
    log.info('frp', `frps ${action}`, { code: r.code })
    if (r.code !== 0) {
      // 没成也查一遍：页面上的状态和日志要换成新的，不然报着错、卡片还写着「运行中」
      await readStatus(conn, c).catch((e: Error) => log.warn('frp', '操作 frps 后查状态失败', { error: e.message }))
      throw new Error(actionError(action, r.out))
    }
    return readStatus(conn, c)
  })
}

/** 部署、同步后顺手查一遍（同一个密码；失败只记日志，作业结果不受影响） */
export const refreshAfterJob = (password?: string) =>
  checkFrps(password).catch((e) => log.warn('frp', '部署后查 frps 状态失败', { error: (e as Error).message }))

/**
 * 本机令牌改用服务器上的（用户 2026-12-22 问「令牌是从服务器获取的么」：令牌是本机生成、部署 / 同步时写到服务器；
 * 两边不一样时，除了「同步参数」把本机的写过去，也可以反过来用服务器上的，不用动服务器）。本机 frpc 在跑就按新令牌重连
 */
export async function adoptServerToken(password?: string): Promise<FrpsStatus> {
  return withConn(password, async (conn, c) => {
    const r = await runAsRoot(conn, `cat ${REMOTE_DIR}/frps.toml 2>/dev/null || true`, { keep: STATUS_KEEP })
    const token = parseFrpsToml(r.out).token
    if (!token) throw new Error(t('服务器上的 frps 配置里没有令牌：先部署到服务器'))
    await putSecret('frpToken', token)
    log.info('frp', '本机令牌改用服务器上的')
    if (frpcRunning()) await restartFrpc()
    return readStatus(conn, c)
  })
}
