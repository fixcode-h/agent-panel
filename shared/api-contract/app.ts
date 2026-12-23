/**
 * 面板自己的版本、更新和「被打断的对话」的接口契约（写法见 ./define.ts；
 * 服务端 server/update/index.ts、server/restart-interrupted.ts）。结构在 shared/version.ts
 */
import { z } from 'zod'
import type { AppReleases, AppUpdateBusy, AppUpdateJob, InterruptedTasks } from '../version.ts'
import { DataGap } from '../data.ts'
import { endpoint, shaped } from './define.ts'

const Job = z.looseObject({
  id: z.string(),
  tag: z.string(),
  status: z.enum(['running', 'done', 'failed', 'confirm']),
  phase: z.string(),
  received: z.number(),
  total: z.number(),
})
/** 旧版本读不全现在的数据时，用户选的：只换程序，还是连数据一起回到升级前 */
const Choice = z.enum(['keep', 'restore']).optional()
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
  /** 能退回哪个版本，和它读不了哪些数据（有就在确认框里写明、让用户选） */
  rollbackInfo: endpoint({
    method: 'GET',
    path: '/app/rollback',
    res: z.object({ version: z.string(), data: DataGap.optional() }),
  }),
  /** 有后台作业在跑时不带 force 会回 409（说明是哪几个）；带了就先停掉它们。旧版本读不全数据、又没带 data 也回 409 */
  rollback: endpoint({
    method: 'POST',
    path: '/app/rollback',
    body: z.object({ force: z.boolean().optional(), data: Choice }),
    res: z.object({ version: z.string() }),
  }),
  // 本地安装包：上传是二进制请求体，不走契约（web/src/lib/app-update.ts 的 uploadLocalPackage）
  /** 选了包又不装：删掉解压出来的文件 */
  discardLocalPackage: endpoint({
    method: 'DELETE',
    path: '/app/local-package/:id',
    res: z.looseObject({ ok: z.boolean() }),
  }),
  /** 用检查过的本地安装包更新：马上返回作业，进度和在线更新显示在同一处 */
  installLocalPackage: endpoint({
    method: 'POST',
    path: '/app/local-package/:id/install',
    body: z.object({ data: Choice }),
    res: UpdateJob,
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
