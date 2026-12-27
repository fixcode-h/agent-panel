/**
 * UDP 怎么走：线路能转的就从代理出去；转不了的不放出去，程序会自己改用 TCP（网页、Agent 都这样），照样走代理。
 * 不能直接都转：线路不转时包会石沉大海，程序要等到超时才改用 TCP，看起来就是卡住
 */
import { proxyOf } from './kernel-config.ts'
import type { AppProxyConfig, AppProxyProgram } from './schema.ts'

/**
 * 没单独设过时按程序定：面板里的 Agent 只用 TCP，不开；别的程序开。
 * 接管组件认 UDP 是按本机端口查是哪个程序的，端口刚被别的程序用过时有可能认错，用不着的就不开
 */
export const wantsUdp = (a: Pick<AppProxyProgram, 'udp' | 'cli'>) => a.udp ?? !a.cli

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
