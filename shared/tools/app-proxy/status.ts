/** 从配置和检测结果推出每个程序的状态，文字说明也在这里定，服务端推给页面直接显示 */
import { t } from '../../i18n.ts'
import { proxyOf } from './kernel-config.ts'
import type { AppProxyConfig, AppProxyProgram, CaptureStatus, ProgramState, ProxyStatus } from './schema.ts'

export interface World {
  config: AppProxyConfig
  /** 内核在不在跑；没跑时名单里的程序都不能联网 */
  kernel: boolean
  kernelError: string
  /** 接管组件：没装时名单不起作用；装了没在跑时由防火墙兜底拦着 */
  capture: Pick<CaptureStatus, 'state' | 'detail'>
  proxies: Record<string, Pick<ProxyStatus, 'state' | 'why'>>
}

/** 静态 IP 先经过的订阅关着：静态 IP 自己开着也出不去 */
export function closedBy(config: AppProxyConfig, proxyId: string) {
  const p = config.proxies.find((x) => x.id === proxyId)
  if (!p) return null
  if (!p.enabled) return p
  if (p.kind !== 'static' || !p.through) return null
  const s = config.proxies.find((x) => x.id === p.through)
  return s && !s.enabled ? s : null
}

export function programState(w: World, a: AppProxyProgram): { state: ProgramState; proxy: string; why: string } {
  const p = proxyOf(w.config, a.via)
  const proxy = p?.id ?? ''
  if (w.capture.state === 'missing') return { state: 'bare', proxy, why: t('接管组件没装') }
  if (!w.config.on) return { state: 'alloff', proxy, why: t('总开关关着') }
  if (!a.enabled) return { state: 'off', proxy, why: t('开关关着') }
  if (!p) return { state: 'none', proxy, why: t('还没有能走的代理') }
  const closed = closedBy(w.config, p.id)
  if (closed) return { state: 'poff', proxy, why: t('「{name}」关着', { name: closed.name }) }
  if (!w.kernel) return { state: 'core', proxy, why: w.kernelError || t('代理内核没在运行') }
  if (w.capture.state === 'error' || w.capture.state === 'stopped')
    return { state: 'core', proxy, why: w.capture.detail || t('接管组件没在运行') }
  const s = w.proxies[p.id]
  if (s?.state === 'down') return { state: 'down', proxy, why: s.why }
  if (!s || s.state === 'checking' || w.capture.state === 'starting') return { state: 'checking', proxy, why: '' }
  return { state: 'on', proxy, why: '' }
}

/** 这个状态下程序能不能联网：检测中的先按能联网算，结果几秒就出来 */
export const online = (s: ProgramState) => s === 'on' || s === 'checking'

/** 走这个代理的程序（包括走统一出口、而统一出口就是它的） */
export const usersOf = (config: AppProxyConfig, proxyId: string) =>
  config.programs.filter((a) => {
    const p = proxyOf(config, a.via)
    return p?.id === proxyId || (p?.kind === 'static' && p.through === proxyId)
  })
