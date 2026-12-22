import { toolsContract as C } from '@shared/api-contract/tools'
import type { FrpcState, FrpOverview } from '@shared/tools/frp/schema'
import { call } from '@/lib/api/call'
import { useResource } from '@/lib/api/use-resource'
import type { ToolBadge } from '../registry'
import { linkPill } from './frps-view'

/** 小工具列表里那一行的现状：远程桌面连着、正在连还是连不上；没启动时不写，照旧显示说明 */
export function useFrpBadge(): ToolBadge | null {
  const { data } = useResource<{ state: FrpcState }>(() => call(C.frpcState), {
    push: { event: 'frp', take: ({ overview }: { overview: FrpOverview }) => ({ state: overview.frpc.state }) },
  })
  if (!data || data.state === 'off') return null
  const { tone, label } = linkPill(data.state)
  return { tone, text: label }
}
