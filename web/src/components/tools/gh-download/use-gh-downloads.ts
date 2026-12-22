import { t } from '@shared/i18n'
import { toolsContract as C } from '@shared/api-contract/tools'
import type { GhDownloadJob, GhDownloadOverview } from '@shared/tools/gh-download'
import { call } from '@/lib/api/call'
import { useResource } from '@/lib/api/use-resource'
import type { ToolBadge } from '../registry'

/** 下载记录、默认目录和来源：取一次，之后进度由服务端推（server/tools/gh-download.ts），不轮询 */
export const useGhDownloads = () =>
  useResource<GhDownloadOverview>(() => call(C.ghDownloads), {
    push: {
      event: 'gh-download',
      take: ({ jobs }: { jobs: GhDownloadJob[] }, cur) => (cur ? { ...cur, jobs } : undefined),
    },
  })

/** 小工具列表里那一行的现状：有在下的就写几个 */
export function useGhBadge(): ToolBadge | null {
  const n = useGhDownloads().data?.jobs.filter((j) => j.status === 'running').length ?? 0
  return n ? { tone: 'run', text: t('{n} 个在下载', { n }) } : null
}
