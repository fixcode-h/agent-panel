import { t } from '@shared/i18n'
import type { FrpOverview, FrpsStatus, RdpReport } from '@shared/tools/frp/schema'
import type { StatusTone } from '@/components/ui/status-pill'

/** 状态胶囊：颜色 + 字 */
export interface Pill {
  tone: StatusTone
  label: string
}

/** 服务器上的 frps 现在怎样；没查过时不猜装没装 */
export function frpsPill(s: FrpsStatus | null, hasHost: boolean): Pill {
  if (!s) return { tone: 'idle', label: hasHost ? t('还没查') : t('没填服务器') }
  if (s.error) return { tone: 'err', label: t('查不到') }
  if (!s.installed) return { tone: 'idle', label: t('没部署') }
  if (s.active === 'active') return { tone: 'ok', label: t('运行中') }
  if (s.active === 'activating') return { tone: 'run', label: t('正在启动') }
  if (s.active === 'failed') return { tone: 'err', label: t('启动失败') }
  return { tone: 'wait', label: t('已停止') }
}

/** 本机 frpc */
export const frpcPill = (state: FrpOverview['frpc']['state']): Pill =>
  ({
    off: { tone: 'idle' as const, label: t('没有运行') },
    starting: { tone: 'run' as const, label: t('正在连接') },
    running: { tone: 'ok' as const, label: t('运行中') },
    error: { tone: 'err' as const, label: t('出错了') },
  })[state]

/** 整条链路：标题条和工具列表上的那一句。只说 frpc 连没连上，安全组放没放行要靠连通测试 */
export const linkPill = (state: FrpOverview['frpc']['state']): Pill =>
  ({
    off: { tone: 'idle' as const, label: t('没有连接') },
    starting: { tone: 'run' as const, label: t('正在连接') },
    running: { tone: 'ok' as const, label: t('已连上云服务器') },
    error: { tone: 'err' as const, label: t('连不上云服务器') },
  })[state]

/** 本机远程桌面检查的结论：有没过的是红，只有建议是黄；没查过不下结论 */
export function rdpPill(r: RdpReport | null): Pill {
  if (!r) return { tone: 'idle', label: t('没检查过') }
  const bad = r.items.filter((x) => x.ok === false && !x.warn).length
  const warn = r.items.filter((x) => x.ok === false && x.warn).length
  if (bad) return { tone: 'err', label: t('{n} 项要处理', { n: bad }) }
  if (warn) return { tone: 'wait', label: t('{n} 条建议', { n: warn }) }
  return { tone: 'ok', label: t('可以连') }
}

/** systemd 的时间「Fri 2026-12-11 09:12:40 CST」只留「12-11 09:12」，完整的放悬停提示 */
export const shortTime = (s: string) => /\d{4}-(\d{2}-\d{2}) (\d{2}:\d{2})/.exec(s)?.slice(1).join(' ') ?? s

/** 服务器上和本机对不上的参数（FrpsStatus.stale 的键）的显示名 */
export const staleLabel = (k: string) =>
  ({ bindPort: t('frpc 连接端口'), ports: t('可映射的端口段'), token: t('连接令牌'), tls: t('强制 TLS') })[k] ?? k

export const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`
