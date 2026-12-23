/**
 * 小工具里分几步做的事（部署、安装、卸载、下载程序包）共用的形状：
 * 服务端由 server/tools/step-job.ts 跑，页面用 web/src/components/tools/frame/ToolSteps.tsx 画
 */
import { z } from 'zod'

export const ToolStep = z.object({
  id: z.string(),
  title: z.string(),
  state: z.enum(['wait', 'run', 'ok', 'fail', 'skip']),
  detail: z.string().default(''),
  /** 进度百分比，-1 = 不确定 */
  percent: z.number().optional(),
  /** 失败时给的处理办法 */
  hint: z.string().optional(),
})
export type ToolStep = z.infer<typeof ToolStep>

/** 一个工具同一时间只跑一个，进度推给页面；kinds 是这个工具有哪几种 */
export const stepJobOf = <K extends string>(kinds: readonly [K, ...K[]]) =>
  z.object({
    kind: z.enum(kinds),
    steps: z.array(ToolStep),
    running: z.boolean(),
    /** 现在为什么停不下来，代替「取消」显示；能取消时是空串 */
    noCancel: z.string(),
    error: z.string(),
    startedAt: z.number(),
    endedAt: z.number().optional(),
  })

export interface StepJob<K extends string = string> {
  kind: K
  steps: ToolStep[]
  running: boolean
  noCancel: string
  error: string
  startedAt: number
  endedAt?: number
}
