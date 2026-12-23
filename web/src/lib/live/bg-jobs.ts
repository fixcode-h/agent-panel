/**
 * 后台作业（ADR 0075）：侧栏底部的作业状态和列表共用。先取一次，之后跟着服务端推送的 bg-jobs 事件走，不轮询。
 */
import { bgJobsContract as C } from '@shared/api-contract/bg-jobs'
import { sortJobs, type BgJob } from '@shared/jobs/types'
import { call } from '@/lib/api/call'
import { useResource } from '@/lib/api/use-resource'

const NONE: BgJob[] = []

export function useBgJobs() {
  const r = useResource(() => call(C.list).then((x) => sortJobs(x.jobs)), {
    push: { event: 'bg-jobs', take: (p: { jobs: BgJob[] }) => sortJobs(p.jobs) },
  })
  return [r.data ?? NONE, r.set] as const
}
