/**
 * 后台作业（ADR 0075）：侧栏底部的作业状态和列表共用。先取一次，之后跟着服务端推送的 bg-jobs 事件走，不轮询。
 */
import { bgJobsContract as C } from '@shared/api-contract/bg-jobs'
import { sortJobs, type BgJob } from '@shared/jobs/types'
import { call } from '@/lib/api/call'
import { useResource } from '@/lib/api/use-resource'

const NONE: BgJob[] = []

/** 做到哪了，写在标题后面的小字：有总量写百分比，没有写现在这一步 */
export const jobProgress = (j: BgJob) =>
  j.total ? `${Math.min(100, Math.round(((j.done ?? 0) / j.total) * 100))}%` : (j.phase ?? '')

export function useBgJobs() {
  const r = useResource(() => call(C.list).then((x) => sortJobs(x.jobs)), {
    push: { event: 'bg-jobs', take: (p: { jobs: BgJob[] }) => sortJobs(p.jobs) },
  })
  return [r.data ?? NONE, r.set] as const
}

/**
 * 一组后台作业的「变化签名」：状态、阶段、进度变了它就变。页面自己的状态（模型列表、安装状态）
 * 跟着它重取一次，作业在跑时不用再自己 1 秒轮询一遍（推送本来就到了）
 */
export function useBgJobsKey(pick: (j: BgJob) => boolean) {
  const [jobs] = useBgJobs()
  return jobs
    .filter(pick)
    .map((j) => `${j.id}:${j.status}:${j.phase ?? ''}:${j.done ?? ''}`)
    .join('|')
}
