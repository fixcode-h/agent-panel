/** 读内核的日志行：哪个程序连了哪个网站、是通了还是被拦下、代理为什么连不上 */
import { t } from '../../i18n.ts'

export interface KernelLine {
  kind: 'open' | 'reject' | 'fail'
  /** 组名（p-<程序>）或检测入口走的代理名 */
  group: string
  host: string
  error: string
}

const OPEN = /^\[(?:TCP|UDP)\] \S+ --> (\S+) using ([^\s[]+)(?:\[(.+)\])?$/
const FAIL = /^\[(?:TCP|UDP)\] dial (\S+) (?:\(match [^)]*\) )?\S+ --> (\S+) error: (.*)$/

export function parseKernelLine(s: string): KernelLine | null {
  const f = FAIL.exec(s)
  if (f) return { kind: 'fail', group: f[1]!, host: f[2]!, error: f[3]! }
  const o = OPEN.exec(s)
  if (!o) return null
  return { kind: o[3] === 'REJECT' || o[2] === 'REJECT' ? 'reject' : 'open', group: o[2]!, host: o[1]!, error: '' }
}

/** 内核报的英文错误换成能看懂的一句；认不出的原样给 */
export function dialErrorText(error: string) {
  const e = error.toLowerCase()
  if (/auth|username|password|407|rejected username/.test(e)) return t('账号或密码不对')
  if (/i\/o timeout|deadline exceeded|timed? ?out/.test(e)) return t('连接超时，没有回应')
  if (/refused/.test(e)) return t('对方拒绝连接，端口可能不对')
  if (/no such host|lookup /.test(e)) return t('找不到这个地址')
  if (/unreachable|no route/.test(e)) return t('网络不通')
  if (/eof|reset by peer|forcibly closed|closed/.test(e)) return t('连上后马上被断开')
  if (/tls|certificate|handshake/.test(e)) return t('加密握手失败，协议可能不对')
  return error.trim().slice(0, 200)
}
