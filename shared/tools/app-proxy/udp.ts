/**
 * UDP 怎么走：程序开了、线路又能转的，从代理出去；其余的不放出去，程序会自己改用 TCP（网页、Agent 都这样），照样走代理。
 * 不能直接都转：线路不转时包会石沉大海，程序要等到超时才改用 TCP，看起来就是卡住
 */
import { proxyOf } from './kernel-config.ts'
import type { AppProxyConfig, AppProxyProgram } from './schema.ts'

/**
 * 默认不开，要用 UDP 的程序（语音、游戏）自己打开。
 * 接管组件认 UDP 是按本机端口查是哪个程序的，发完就关的端口查不到，那个包会直接连出去（真机上在网卡上数出来的，ADR 0111）；
 * 不开时 UDP 出不去，程序改用 TCP，一个都不会直接连
 */
export const wantsUdp = (a: Pick<AppProxyProgram, 'udp'>) => a.udp === true

/** proxy 从代理出去；tcp 用户没开；line 这条线路不转；wait 还没测出来；old 接管组件要更新才能转 */
export type UdpWay = 'proxy' | 'tcp' | 'line' | 'wait' | 'old'

export function udpWay(config: AppProxyConfig, a: AppProxyProgram, full: boolean): UdpWay {
  if (!wantsUdp(a)) return 'tcp'
  if (!full) return 'old'
  return ({ yes: 'proxy', no: 'line', '': 'wait' } as const)[proxyOf(config, a.via)?.udp ?? '']
}

/** UDP 要转进代理的程序 */
export const udpPrograms = (config: AppProxyConfig) =>
  config.programs.filter((a) => udpWay(config, a, true) === 'proxy')
