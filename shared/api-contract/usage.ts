/**
 * 设置里的用量统计的接口契约（写法见 ./define.ts；服务端 /usage）：按天 / 周 / 月聚合各轮执行的 token，
 * 也可以按项目 / 对话 / 角色 / CLI / 供应商 / 模型分组，聚合在服务端做。
 */
import { z } from 'zod'
import type { UsageReport } from '../usage.ts'
import type { SpendState } from '../spend/cap.ts'
import { endpoint, shaped } from './define.ts'

export const usageContract = {
  /** 查询参数 grain（day / week / month）、count、groupBy（USAGE_GROUPS 的 id，不带按时间） */
  report: endpoint({
    method: 'GET',
    path: '/usage',
    res: shaped<UsageReport>(
      z.looseObject({ grain: z.string(), from: z.string(), to: z.string(), buckets: z.array(z.looseObject({})) }),
    ),
  }),
  /** 全局上限用到哪了：用量页顶上和设置里显示；跨过提醒线、到上限时由服务端推送，不轮询 */
  spend: endpoint({
    method: 'GET',
    path: '/usage/spend',
    res: shaped<SpendState>(
      z.looseObject({
        on: z.boolean(),
        spent: z.number(),
        ratio: z.number(),
        level: z.enum(['ok', 'warn', 'over']),
        unpriced: z.number(),
      }),
    ),
  }),
}
