import { t } from '@shared/i18n'
import { hhmm, pad2 } from '@shared/datetime'
import { formatBytes } from '@shared/memory'
import { proxyOf } from '@shared/tools/app-proxy/kernel-config'
import type {
  AppProxyItem,
  AppProxyOverview,
  ProgramState,
  ProgramStatus,
  ProxyStatus,
} from '@shared/tools/app-proxy/schema'
import { closedBy, online } from '@shared/tools/app-proxy/status'
import type { StatusTone } from '@/components/ui/status-pill'

/** 右边正在看的那一项 */
export type Selected = { kind: 'program' | 'proxy'; id: string }

export const STATE: Record<ProgramState, { tone: StatusTone; label: () => string }> = {
  on: { tone: 'ok', label: () => t('走代理中') },
  checking: { tone: 'run', label: () => t('正在检测') },
  off: { tone: 'idle', label: () => t('已关，暂停联网') },
  poff: { tone: 'wait', label: () => t('代理关着，暂停联网') },
  alloff: { tone: 'wait', label: () => t('总开关关着，暂停联网') },
  down: { tone: 'err', label: () => t('代理断了，等它恢复') },
  core: { tone: 'err', label: () => t('组件没运行，走不了代理') },
  none: { tone: 'wait', label: () => t('还没有能走的代理') },
  bare: { tone: 'err', label: () => t('没接管，在直接上网') },
}

const CHECKING: ProgramStatus = { state: 'checking', since: 0, proxy: '', why: '' }
export const programOf = (o: AppProxyOverview, id: string) => o.programs[id] ?? CHECKING

const NO_STATUS: ProxyStatus = {
  state: 'checking',
  since: 0,
  ms: null,
  why: '',
  broken: '',
  node: '',
  nodeMs: null,
  exit: null,
  checks: [],
  downToday: { times: 0, ms: 0 },
}
export const statusOf = (o: AppProxyOverview, id: string) => o.proxies[id] ?? NO_STATUS

/** 代理在列表和胶囊里的状态。先经过的订阅关着时它自己开着也出不去，要写明是谁关着 */
export function proxyLook(o: AppProxyOverview, p: AppProxyItem): { tone: StatusTone; label: string } {
  if (!p.enabled) return { tone: 'idle', label: t('已关') }
  const by = closedBy(o.config, p.id)
  if (by) return { tone: 'wait', label: t('「{name}」关着', { name: by.name }) }
  const s = statusOf(o, p.id)
  if (o.kernel.state === 'error') return { tone: 'err', label: t('内核没运行') }
  if (s.state === 'down') return { tone: 'err', label: t('连不上') }
  if (s.state === 'ok') return { tone: 'ok', label: t('能用') }
  return { tone: 'run', label: t('正在检测') }
}

export const ms = (n: number | null) => (n === null ? '—' : `${n} ms`)
export const rate = (n: number) => (n ? `${formatBytes(n)}/s` : '0')
export const size = (n: number) => (n ? formatBytes(n) : '0')

/** 今天的只写时分，更早的带上日期 */
export function clock(at: number) {
  const d = new Date(at)
  const today = new Date().setHours(0, 0, 0, 0)
  return at >= today ? hhmm(d) : `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${hhmm(d)}`
}

/** 刚刚 / 3 分钟前 / 2 小时前：核对出口、更新订阅的时间 */
export function ago(at: number, now: number) {
  const s = Math.max(0, Math.round((now - at) / 1000))
  if (s < 60) return t('刚刚')
  if (s < 3600) return t('{n} 分钟前', { n: Math.floor(s / 60) })
  if (s < 86400) return t('{n} 小时前', { n: Math.floor(s / 3600) })
  return t('{n} 天前', { n: Math.floor(s / 86400) })
}

export const place = (e: { country: string; city: string } | null) => [e?.country, e?.city].filter(Boolean).join(' ')

/** 「从哪里出去」的选项：统一出口在最前，其余代理各一项 */
export function viaOptions(o: AppProxyOverview) {
  const exit = proxyOf(o.config, '')
  return [
    { value: '', label: exit ? t('统一出口：{name}', { name: exit.name }) : t('统一出口（还没有代理）') },
    ...o.config.proxies.map((p) => ({ value: p.id, label: t('只走「{name}」', { name: p.name }) })),
  ]
}

/** 标题条上的一句总状态：先说有问题的 */
export function headline(o: AppProxyOverview): { tone: StatusTone; text: string } {
  const { programs } = o.config
  const states = programs.map((a) => programOf(o, a.id).state)
  const count = (...s: ProgramState[]) => states.filter((x) => s.includes(x)).length
  if (!programs.length) return { tone: 'idle', text: t('还没加程序') }
  if (count('bare')) return { tone: 'err', text: t('没装接管组件，名单没起作用') }
  if (!o.config.on) return { tone: 'wait', text: t('总开关关着，{n} 个程序暂停联网', { n: programs.length }) }
  if (count('core')) return { tone: 'err', text: t('组件没运行，{n} 个程序走不了代理', { n: count('core') }) }
  if (count('down')) return { tone: 'err', text: t('代理断了，{n} 个程序在等它恢复', { n: count('down') }) }
  if (count('poff')) return { tone: 'wait', text: t('代理关着，{n} 个程序暂停联网', { n: count('poff') }) }
  if (count('none')) return { tone: 'wait', text: t('还没有代理，{n} 个程序在等着', { n: count('none') }) }
  const lost = programs.filter((a) => o.files[a.id]?.missing).length
  if (lost) return { tone: 'err', text: t('{n} 个程序的文件找不到了', { n: lost }) }
  const on = states.filter(online).length
  const off = count('off')
  if (!on) return { tone: 'idle', text: t('{n} 个程序都关着', { n: off }) }
  return {
    tone: 'ok',
    text: off ? t('{n} 个走代理，{m} 个已关', { n: on, m: off }) : t('{n} 个程序走代理', { n: on }),
  }
}

/** 完整路径太长时只留后面三段：前面的安装目录对认程序没用，全的放在悬停里 */
export function shortPath(file: string) {
  const parts = file.split(/[\\/]/)
  const sep = file.includes('\\') ? '\\' : '/'
  return parts.length > 4 ? `…${sep}${parts.slice(-3).join(sep)}` : file
}
export const fileName = (file: string) => file.split(/[\\/]/).pop() ?? file
