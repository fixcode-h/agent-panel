/**
 * 面板自己的版本、更新和「被打断的对话」的接口契约（写法见 ./define.ts；
 * 服务端 server/update/index.ts、server/restart-interrupted.ts）。结构在 shared/version.ts
 */
import { z } from 'zod'
import type { AppReleases, AppUpdateBusy, AppUpdateJob, InterruptedTasks } from '../version.ts'
import { endpoint, shaped } from './define.ts'

const Job = z.looseObject({
  id: z.string(),
  tag: z.string(),
  status: z.enum(['running', 'done', 'failed']),
  phase: z.string(),
  received: z.number(),
  total: z.number(),
})
const UpdateJob = shaped<AppUpdateJob>(Job)
const Interrupted = shaped<InterruptedTasks>(
  z.looseObject({
    at: z.string(),
    acknowledged: z.boolean(),
    tasks: z.array(z.looseObject({ id: z.string(), title: z.string(), doing: z.string() })),
  }),
)

export const appContract = {
  version: endpoint({
    method: 'GET',
    path: '/app/version',
    res: z.object({ current: z.string(), packaged: z.boolean(), previous: z.string().optional() }),
  }),
  /** 查询参数 refresh=1：马上问 GitHub；cached=1：只读上次检查存下的列表，不联网 */
  releases: endpoint({
    method: 'GET',
    path: '/app/releases',
    res: shaped<AppReleases>(
      z.looseObject({
        current: z.string(),
        packaged: z.boolean(),
        releases: z.array(z.looseObject({ tag: z.string() })),
      }),
    ),
  }),
  install: endpoint({ method: 'POST', path: '/app/install', body: z.object({ tag: z.string() }), res: UpdateJob }),
  installJob: endpoint({ method: 'GET', path: '/app/install/:id', res: UpdateJob }),
  /** 正在跑的那次更新；没有时是 null（探查那边读成 undefined，两种都认） */
  installCurrent: endpoint({
    method: 'GET',
    path: '/app/install-current',
    res: shaped<AppUpdateBusy | null>(z.looseObject({ job: Job, stale: z.boolean() }).nullish()),
  }),
  forceInstall: endpoint({ method: 'POST', path: '/app/install/:id/force', body: z.object({}), res: UpdateJob }),
  rollback: endpoint({
    method: 'POST',
    path: '/app/rollback',
    body: z.object({}),
    res: z.object({ version: z.string() }),
  }),
  /** 被上次「强制更新」打断的任务 */
  interrupted: endpoint({ method: 'GET', path: '/app/interrupted', res: Interrupted }),
  interruptedAck: endpoint({ method: 'POST', path: '/app/interrupted/ack', body: z.object({}), res: Interrupted }),
  /** 被上次面板退出 / 重启打断的顶层对话 */
  restartInterrupted: endpoint({ method: 'GET', path: '/app/restart-interrupted', res: Interrupted }),
  restartInterruptedAck: endpoint({
    method: 'POST',
    path: '/app/restart-interrupted/ack',
    body: z.object({}),
    res: Interrupted,
  }),
}
