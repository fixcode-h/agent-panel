/**
 * 本机远程桌面检查（只有 Windows）：系统版本、远程桌面开没开、端口、NLA、账户锁定策略。
 * 只读注册表和 `net accounts`，不改系统设置（要管理员权限），也不碰 Windows 账号密码。
 */
import { t } from '../../../shared/i18n.ts'
import type { RdpReport } from '../../../shared/tools/frp/schema.ts'
import { capture } from '../../exec/process.ts'
import { tcpPing } from './conn-test.ts'

const TS = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Terminal Server'
const RDP_TCP = `${TS}\\WinStations\\RDP-Tcp`
const NT = 'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion'

/** reg query 的一个值：REG_DWORD 转成数字，REG_SZ 原样 */
export function parseRegValue(out: string, name: string): string | number | undefined {
  const m = out.match(new RegExp(`^\\s*${name}\\s+REG_(\\w+)\\s+(.*)$`, 'mi'))
  if (!m) return undefined
  const v = m[2].trim()
  return m[1].toUpperCase() === 'DWORD' ? Number.parseInt(v, 16) : v
}

/** net accounts 的「锁定阈值」：数字 = 开着；Never / 从不 = 没开；读不出返回 undefined */
export function parseLockout(out: string): number | undefined {
  const line = out.split(/\r?\n/).find((l) => /lockout threshold|锁定阈值/i.test(l))
  if (!line) return undefined
  const n = line.match(/(\d+)\s*$/)
  return n ? Number(n[1]) : 0
}

async function reg(key: string, name: string) {
  const r = await capture('reg', ['query', key, '/v', name], process.cwd(), process.env, 5000)
  return r.code === 0 ? parseRegValue(r.stdout, name) : undefined
}

export async function rdpCheck(): Promise<RdpReport> {
  if (process.platform !== 'win32') return { supported: false, port: 3389, items: [] }
  const [edition, product, deny, port0, nla] = await Promise.all([
    reg(NT, 'EditionID'),
    reg(NT, 'ProductName'),
    reg(TS, 'fDenyTSConnections'),
    reg(RDP_TCP, 'PortNumber'),
    reg(RDP_TCP, 'UserAuthentication'),
  ])
  const port = typeof port0 === 'number' && port0 > 0 ? port0 : 3389
  const home = typeof edition === 'string' && /^Core/i.test(edition)
  const items: RdpReport['items'] = []
  items.push({
    id: 'edition',
    ok: !home,
    title: String(product ?? edition ?? 'Windows'),
    detail: home ? t('家庭版不能被远程桌面连接：要换专业版，或改用别的远程软件') : t('支持被远程桌面连接'),
  })
  items.push({
    id: 'enabled',
    ok: deny === 0,
    title: deny === 0 ? t('远程桌面已开启') : t('远程桌面没开'),
    detail: deny === 0 ? t('端口 {port}', { port: String(port) }) : t('在「设置 → 系统 → 远程桌面」里打开'),
  })
  let listening = false
  try {
    await tcpPing('127.0.0.1', port, 1500)
    listening = true
  } catch {
    listening = false
  }
  items.push({
    id: 'listening',
    ok: listening,
    title: listening
      ? t('本机 {port} 端口在听', { port: String(port) })
      : t('本机 {port} 端口没有在听', { port: String(port) }),
    detail: listening ? '' : t('远程桌面服务（TermService）没在运行'),
  })
  items.push({
    id: 'nla',
    ok: nla === 1,
    warn: nla !== 1,
    title: nla === 1 ? t('网络级身份验证（NLA）已开') : t('网络级身份验证（NLA）没开'),
    detail: nla === 1 ? t('没登录前不给出桌面画面') : t('建议打开：公网端口上没登录就能看到登录界面'),
  })
  const na = await capture('net', ['accounts'], process.cwd(), process.env, 5000)
  const lockout = na.code === 0 ? parseLockout(na.stdout) : undefined
  items.push({
    id: 'lockout',
    ok: lockout === undefined ? null : lockout > 0,
    warn: !lockout,
    title:
      lockout === undefined
        ? t('读不出账户锁定策略')
        : lockout > 0
          ? t('账户锁定已开（连续输错 {n} 次锁定）', { n: String(lockout) })
          : t('没开「账户锁定」：公网端口会被扫描、反复试密码'),
    detail: lockout ? '' : t('建议：安全组只放行常用的访问 IP；或用管理员运行 net accounts /lockoutthreshold:10'),
  })
  items.push({
    id: 'password',
    ok: null,
    title: t('登录账号要设密码'),
    detail: t('空密码的账号 Windows 默认不许远程登录；用这台电脑的 Windows 账号和密码连'),
  })
  return { supported: true, port, items }
}
